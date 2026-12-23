//! ChatGPT account used from the desktop app: OAuth session and OCR/description calls.
//!
//! Tokens never leave this process. The endpoint is the one of the Codex client, which
//! OpenAI does not document as a public API: see documentation/desktop.md.

use crate::{
    local_ocr::{validate_image_payload, Bubble},
    platform,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{State, Url};
use tokio::{
    sync::{Semaphore, SemaphorePermit},
    time::sleep,
};

const CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
const REDIRECT_URI: &str = "http://localhost:1455/auth/callback";
const CALLBACK_ADDRESS: &str = "127.0.0.1:1455";
const CALLBACK_PATH: &str = "/auth/callback";
const AUTHORIZE_URL: &str = "https://auth.openai.com/oauth/authorize";
const TOKEN_URL: &str = "https://auth.openai.com/oauth/token";
const RESPONSES_URL: &str = "https://chatgpt.com/backend-api/codex/responses";
const DEFAULT_OCR_MODEL: &str = "gpt-5.6-luna";
/// The page chooses the model, so only the families this release was written for are accepted.
const MODEL_FAMILIES: [&str; 2] = ["gpt-5", "gpt-6"];
const LOGIN_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_PARALLEL_CALLS: usize = 4;
const MAX_CALLS_PER_WINDOW: usize = 30;
const CALL_WINDOW: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub struct ChatGptState {
    client: reqwest::Client,
    session: Arc<Mutex<Option<ChatGptSession>>>,
    refresh_lock: Arc<tokio::sync::Mutex<()>>,
    limiter: Arc<CallLimiter>,
}

#[derive(Clone)]
struct ChatGptSession {
    access_token: String,
    refresh_token: Option<String>,
    account_id: String,
    email: Option<String>,
    expires_at: Instant,
}

impl Default for ChatGptState {
    fn default() -> Self {
        Self {
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(180))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
            session: Arc::new(Mutex::new(None)),
            refresh_lock: Arc::new(tokio::sync::Mutex::new(())),
            limiter: Arc::new(CallLimiter::new(
                MAX_PARALLEL_CALLS,
                MAX_CALLS_PER_WINDOW,
                CALL_WINDOW,
            )),
        }
    }
}

impl ChatGptState {
    fn session(&self) -> Result<std::sync::MutexGuard<'_, Option<ChatGptSession>>, String> {
        self.session
            .lock()
            .map_err(|_| "Session ChatGPT indisponible.".to_string())
    }

    /// Applies the outcome of a call only if the session it started with is still current:
    /// a logout or a new login during the call wins.
    fn replace_session(
        &self,
        expected: &ChatGptSession,
        next: Option<ChatGptSession>,
    ) -> Result<bool, String> {
        let mut current = self.session()?;
        let unchanged = current
            .as_ref()
            .is_some_and(|session| session.access_token == expected.access_token);
        if unchanged {
            *current = next;
        }
        Ok(unchanged)
    }
}

/// Bounds what a compromised page could spend on the user's account. Calls wait their turn.
struct CallLimiter {
    slots: Semaphore,
    starts: tokio::sync::Mutex<VecDeque<Instant>>,
    max_per_window: usize,
    window: Duration,
}

impl CallLimiter {
    fn new(parallel: usize, max_per_window: usize, window: Duration) -> Self {
        Self {
            slots: Semaphore::new(parallel),
            starts: tokio::sync::Mutex::new(VecDeque::with_capacity(max_per_window)),
            max_per_window,
            window,
        }
    }

    async fn acquire(&self) -> SemaphorePermit<'_> {
        let permit = self
            .slots
            .acquire()
            .await
            .expect("the semaphore is never closed");
        let mut starts = self.starts.lock().await;
        if starts.len() == self.max_per_window {
            if let Some(oldest) = starts.pop_front() {
                sleep(self.window.saturating_sub(oldest.elapsed())).await;
            }
        }
        starts.push_back(Instant::now());
        permit
    }
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    id_token: Option<String>,
    expires_in: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct ChatGptAuthStatus {
    connected: bool,
    email: Option<String>,
    model: &'static str,
}

#[derive(Debug, Serialize)]
pub struct ChatGptOcrResponse {
    bubbles: Vec<Bubble>,
    elapsed_ms: u64,
    model: String,
}

#[derive(Debug, Serialize)]
pub struct ChatGptTextResponse {
    text: String,
    elapsed_ms: u64,
    model: String,
}

/// Request target of an HTTP request, once its headers are complete.
fn read_request_target(stream: &mut TcpStream) -> io::Result<String> {
    // Windows sockets inherit the non-blocking mode of the listener that accepted them.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let mut request = Vec::new();
    let mut chunk = [0_u8; 2048];
    while !request.windows(4).any(|window| window == b"\r\n\r\n") {
        let size = stream.read(&mut chunk)?;
        if size == 0 || request.len() > 16 * 1024 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        request.extend_from_slice(&chunk[..size]);
    }
    let text = String::from_utf8_lossy(&request);
    let mut words = text.lines().next().unwrap_or_default().split(' ');
    match (words.next(), words.next()) {
        (Some("GET"), Some(target)) => Ok(target.to_string()),
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}

/// `None` for anything that is not the answer to this login attempt.
fn oauth_answer(target: &str, expected_state: &str) -> Option<Result<String, String>> {
    let url = Url::parse(REDIRECT_URI).ok()?.join(target).ok()?;
    let parameter = |name: &str| {
        url.query_pairs()
            .find_map(|(key, value)| (key == name).then(|| value.into_owned()))
    };
    if url.path() != CALLBACK_PATH || parameter("state").as_deref() != Some(expected_state) {
        return None;
    }
    if let Some(error) = parameter("error") {
        return Some(Err(format!("Connexion ChatGPT refusée : {error}")));
    }
    parameter("code").map(Ok)
}

fn respond(stream: &mut TcpStream, status: &str, title: &str, text: &str) {
    let body = format!("<!doctype html><html lang=fr><meta charset=utf-8><title>Poneglyph</title><h1>{title}</h1><p>{text}</p></html>");
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    // The browser may already be gone: the login result does not depend on this page.
    let _ = stream.write_all(response.as_bytes());
}

/// Browsers open speculative connections and other programs probe the port: everything but
/// the expected answer is refused without ending the login.
fn wait_for_oauth_callback(
    listener: &TcpListener,
    expected_state: &str,
    timeout: Duration,
) -> Result<String, String> {
    listener
        .set_nonblocking(true)
        .map_err(|err| format!("Impossible de préparer la connexion ChatGPT : {err}"))?;
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let mut stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            Err(err) => return Err(format!("Erreur pendant la connexion ChatGPT : {err}")),
        };
        let Ok(target) = read_request_target(&mut stream) else {
            continue;
        };
        match oauth_answer(&target, expected_state) {
            Some(Ok(code)) => {
                respond(
                    &mut stream,
                    "200 OK",
                    "Connexion terminée",
                    "Vous pouvez fermer cette page et revenir dans Poneglyph.",
                );
                return Ok(code);
            }
            Some(Err(error)) => {
                respond(
                    &mut stream,
                    "400 Bad Request",
                    "Connexion refusée",
                    "Revenez dans Poneglyph et recommencez.",
                );
                return Err(error);
            }
            None => respond(
                &mut stream,
                "404 Not Found",
                "Page inconnue",
                "Cette adresse ne sert qu'à la connexion ChatGPT.",
            ),
        }
    }
    Err("Connexion ChatGPT expirée. Réessayez.".to_string())
}

fn session_from_tokens(tokens: TokenResponse) -> Result<ChatGptSession, String> {
    let access_claims = jwt_claims(&tokens.access_token)?;
    let account_id = find_string_claim(
        &access_claims,
        &[
            "chatgpt_account_id",
            "https://api.openai.com/auth.chatgpt_account_id",
        ],
    )
    .ok_or_else(|| "Compte ChatGPT introuvable dans le jeton.".to_string())?;
    let email = tokens
        .id_token
        .as_deref()
        .and_then(|token| jwt_claims(token).ok())
        .and_then(|claims| find_string_claim(&claims, &["email"]));
    let expires_in = tokens.expires_in.unwrap_or(3600).max(60);
    Ok(ChatGptSession {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        account_id,
        email,
        expires_at: Instant::now() + Duration::from_secs(expires_in),
    })
}

fn auth_status(session: Option<&ChatGptSession>) -> ChatGptAuthStatus {
    ChatGptAuthStatus {
        connected: session.is_some(),
        email: session.and_then(|session| session.email.clone()),
        model: DEFAULT_OCR_MODEL,
    }
}

async fn refresh_session(state: &ChatGptState) -> Result<ChatGptSession, String> {
    refresh_session_at(state, TOKEN_URL).await
}

async fn refresh_session_at(
    state: &ChatGptState,
    token_url: &str,
) -> Result<ChatGptSession, String> {
    // Concurrent pages reuse one refreshed session rather than rotating the same token twice.
    let _refresh_guard = state.refresh_lock.lock().await;
    let current = state.session()?.clone().ok_or_else(|| {
        "Aucune session ChatGPT. Connectez-vous à ChatGPT dans la configuration API.".to_string()
    })?;
    if current.expires_at > Instant::now() + Duration::from_secs(60) {
        return Ok(current);
    }
    let refresh_token = current
        .refresh_token
        .as_deref()
        .ok_or_else(|| "Session ChatGPT expirée. Reconnectez-vous.".to_string())?;
    let response = state
        .client
        .post(token_url)
        .json(&serde_json::json!({
            "grant_type": "refresh_token",
            "client_id": CLIENT_ID,
            "refresh_token": refresh_token,
        }))
        .send()
        .await
        .map_err(|_| "Impossible de renouveler la session ChatGPT.".to_string())?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "Session ChatGPT expirée ({status}). Reconnectez-vous."
        ));
    }
    let mut tokens: TokenResponse = serde_json::from_str(&text)
        .map_err(|_| "Réponse de renouvellement ChatGPT invalide.".to_string())?;
    if tokens.refresh_token.is_none() {
        tokens.refresh_token.clone_from(&current.refresh_token);
    }
    let mut session = session_from_tokens(tokens)?;
    if session.email.is_none() {
        session.email.clone_from(&current.email);
    }
    if !state.replace_session(&current, Some(session.clone()))? {
        return Err("La session ChatGPT a été fermée pendant cet appel.".to_string());
    }
    Ok(session)
}

fn jwt_claims(token: &str) -> Result<serde_json::Value, String> {
    let payload = token
        .split('.')
        .nth(1)
        .ok_or_else(|| "Jeton ChatGPT invalide.".to_string())?;
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .map_err(|_| "Jeton ChatGPT invalide.".to_string())?;
    serde_json::from_slice(&payload_bytes).map_err(|_| "Jeton ChatGPT invalide.".to_string())
}

fn find_string_claim(value: &serde_json::Value, keys: &[&str]) -> Option<String> {
    match value {
        serde_json::Value::Object(map) => {
            for key in keys {
                if let Some(value) = map.get(*key).and_then(serde_json::Value::as_str) {
                    return Some(value.to_string());
                }
            }
            map.values()
                .find_map(|value| find_string_claim(value, keys))
        }
        serde_json::Value::Array(values) => values
            .iter()
            .find_map(|value| find_string_claim(value, keys)),
        _ => None,
    }
}

fn extract_response_text(value: &serde_json::Value) -> Option<String> {
    if let Some(text) = value.get("output_text").and_then(serde_json::Value::as_str) {
        return Some(text.to_string());
    }
    if let Some(text) = value.get("text").and_then(serde_json::Value::as_str) {
        return Some(text.to_string());
    }
    value
        .get("output")
        .and_then(serde_json::Value::as_array)
        .and_then(|items| {
            items.iter().find_map(|item| {
                item.get("content")
                    .and_then(serde_json::Value::as_array)
                    .and_then(|parts| parts.iter().find_map(extract_response_text))
            })
        })
}

fn chatgpt_service_error(status: u16, code: &str) -> String {
    if matches!(status, 401 | 403)
        || matches!(
            code,
            "invalid_api_key" | "token_expired" | "authentication_error"
        )
    {
        return "CHATGPT_AUTH_REQUIRED: Session ChatGPT refusée. Reconnectez-vous.".to_string();
    }
    if status == 429
        || ["usage_limit", "rate_limit", "quota", "insufficient_quota"]
            .iter()
            .any(|marker| code.contains(marker))
    {
        return "CHATGPT_QUOTA_EXCEEDED: Quota ChatGPT Work/Codex atteint. Reprenez après sa réinitialisation.".to_string();
    }
    if matches!(status, 400 | 404 | 422)
        || matches!(
            code,
            "invalid_request_error"
                | "unsupported_parameter"
                | "model_not_found"
                | "unsupported_model"
        )
    {
        return format!("CHATGPT_REQUEST_REJECTED: Requête ChatGPT refusée (HTTP {status}).");
    }
    if status >= 500 {
        return format!("CHATGPT_SERVICE_UNAVAILABLE: Service ChatGPT indisponible (HTTP {status}). Reprenez plus tard.");
    }
    format!("Appel ChatGPT interrompu ou refusé (HTTP {status}).")
}

fn bounded_chatgpt_error_detail(text: &str, secrets: &[&str]) -> String {
    let mut redacted = text.to_string();
    for secret in secrets {
        if !secret.is_empty() {
            redacted = redacted.replace(secret, "[secret]");
        }
    }
    let mut after_bearer = false;
    let words: Vec<&str> = redacted
        .split_whitespace()
        .map(|word| {
            let redact = after_bearer
                || word.contains("base64,")
                || word.starts_with("sk-")
                || word.len() > 160;
            after_bearer = word.eq_ignore_ascii_case("bearer");
            if redact {
                "[redacted]"
            } else {
                word
            }
        })
        .collect();
    words.join(" ").chars().take(600).collect()
}

fn chatgpt_response_error(status: u16, value: &serde_json::Value, secrets: &[&str]) -> String {
    let error = value
        .get("error")
        .filter(|error| error.is_object())
        .unwrap_or(value);
    let code = error
        .get("code")
        .or_else(|| error.get("type"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let detail = error
        .get("message")
        .or_else(|| value.get("detail"))
        .or_else(|| value.get("error"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let mut message = chatgpt_service_error(status, code);
    let safe_detail = bounded_chatgpt_error_detail(detail, secrets);
    if !safe_detail.is_empty() {
        message.push(' ');
        message.push_str(&safe_detail);
    }
    if let Some(parameter) = error.get("param").and_then(serde_json::Value::as_str) {
        message.push_str(" Paramètre : ");
        message.push_str(&bounded_chatgpt_error_detail(parameter, secrets));
    }
    message
}

fn validate_codex_event(value: &serde_json::Value) -> Result<(), String> {
    let response = value.get("response").unwrap_or(value);
    let event_type = value
        .get("type")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let status = response
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let error = response.get("error").filter(|error| !error.is_null());
    if error.is_some()
        || matches!(
            event_type,
            "error" | "response.failed" | "response.incomplete"
        )
        || matches!(status, "failed" | "incomplete" | "cancelled")
    {
        return Err(chatgpt_response_error(200, response, &[]));
    }
    Ok(())
}

fn parse_codex_response_text(body: &str) -> Result<String, String> {
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(body) {
        validate_codex_event(&value)?;
        return extract_response_text(&value)
            .ok_or_else(|| "Le modèle n'a renvoyé aucun texte.".to_string());
    }
    let mut output_text = None;

    for line in body.lines() {
        let Some(data) = line.strip_prefix("data: ") else {
            continue;
        };
        if data == "[DONE]" {
            continue;
        }
        let Ok(event) = serde_json::from_str::<serde_json::Value>(data) else {
            continue;
        };
        validate_codex_event(&event)?;
        if event.get("type").and_then(serde_json::Value::as_str)
            == Some("response.output_text.done")
        {
            output_text = event
                .get("text")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string);
        }
        if let Some(response) = event.get("response") {
            output_text = extract_response_text(response).or(output_text);
        }
    }

    output_text.ok_or_else(|| "Le modèle n'a renvoyé aucun texte.".to_string())
}

fn parse_codex_response(body: &str) -> Result<Vec<Bubble>, String> {
    let text = parse_codex_response_text(body)?;
    let trimmed = text.trim();
    let without_prefix = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .unwrap_or(trimmed);
    let json_text = without_prefix
        .strip_suffix("```")
        .unwrap_or(without_prefix)
        .trim();
    let value: serde_json::Value = serde_json::from_str(json_text)
        .map_err(|_| "ChatGPT a renvoyé une réponse OCR illisible.".to_string())?;
    let bubbles: Vec<Bubble> = serde_json::from_value(
        value
            .get("bubbles")
            .cloned()
            .ok_or_else(|| "Le JSON OCR ne contient pas bubbles.".to_string())?,
    )
    .map_err(|_| "Le tableau bubbles est invalide.".to_string())?;
    for bubble in &bubbles {
        let [x1, y1, x2, y2] = bubble.bbox;
        if bubble.content.trim().is_empty()
            || !(0..=1000).contains(&x1)
            || !(0..=1000).contains(&y1)
            || !(0..=1000).contains(&x2)
            || !(0..=1000).contains(&y2)
            || x2 <= x1
            || y2 <= y1
        {
            return Err("ChatGPT a renvoyé une bulle OCR invalide.".to_string());
        }
    }
    Ok(bubbles)
}

fn is_supported_model(model: &str) -> bool {
    model.len() <= 100
        && MODEL_FAMILIES.iter().any(|family| {
            model
                .strip_prefix(family)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(['.', '-']))
        })
        && model
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn authorize_url(code_challenge: &str, state: &str) -> Url {
    Url::parse_with_params(
        AUTHORIZE_URL,
        [
            ("response_type", "code"),
            ("client_id", CLIENT_ID),
            ("redirect_uri", REDIRECT_URI),
            ("scope", "openid profile email offline_access"),
            ("code_challenge", code_challenge),
            ("code_challenge_method", "S256"),
            ("state", state),
            ("id_token_add_organizations", "true"),
            ("codex_cli_simplified_flow", "true"),
            ("originator", "poneglyph_desktop"),
        ],
    )
    .expect("the authorization URL is a constant")
}

/// Older web clients send their own PKCE values; they are ignored so that no secret of the
/// exchange ever exists in the page.
#[tauri::command]
pub async fn chatgpt_login(state: State<'_, ChatGptState>) -> Result<ChatGptAuthStatus, String> {
    let listener = TcpListener::bind(CALLBACK_ADDRESS)
        .map_err(|_| "Le port de connexion ChatGPT (1455) est déjà utilisé.".to_string())?;
    let code_verifier = URL_SAFE_NO_PAD.encode(platform::random_bytes::<64>());
    let oauth_state = URL_SAFE_NO_PAD.encode(platform::random_bytes::<32>());
    let code_challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(&code_verifier));
    let url = authorize_url(&code_challenge, &oauth_state);
    let code = tauri::async_runtime::spawn_blocking(move || {
        if !platform::confirm(
            "Poneglyph",
            "Connecter votre compte ChatGPT à Poneglyph ?\n\nLes analyses lancées depuis l'application utiliseront le quota de ce compte.",
        ) {
            return Err("Connexion ChatGPT annulée.".to_string());
        }
        platform::open_in_browser(url.as_str())?;
        wait_for_oauth_callback(&listener, &oauth_state, LOGIN_TIMEOUT)
    })
    .await
    .map_err(|_| "Connexion ChatGPT interrompue.".to_string())??;

    let response = state
        .client
        .post(TOKEN_URL)
        .json(&serde_json::json!({
            "grant_type": "authorization_code",
            "client_id": CLIENT_ID,
            "code": code,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": code_verifier,
        }))
        .send()
        .await
        .map_err(|_| "Échange OAuth ChatGPT impossible.".to_string())?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Connexion ChatGPT impossible ({status})."));
    }
    let tokens: TokenResponse =
        serde_json::from_str(&text).map_err(|_| "Réponse OAuth ChatGPT invalide.".to_string())?;
    let session = session_from_tokens(tokens)?;
    let result = auth_status(Some(&session));
    *state.session()? = Some(session);
    Ok(result)
}

#[tauri::command]
pub async fn get_chatgpt_auth_status(
    state: State<'_, ChatGptState>,
) -> Result<ChatGptAuthStatus, String> {
    Ok(auth_status(state.session()?.as_ref()))
}

#[tauri::command]
pub async fn chatgpt_logout(state: State<'_, ChatGptState>) -> Result<ChatGptAuthStatus, String> {
    *state.session()? = None;
    Ok(auth_status(None))
}

fn multimodal_request_body(
    image_bytes_base64: &str,
    mime_type: &str,
    model: &str,
    fast_mode: bool,
    reasoning_effort: &str,
    prompt: &str,
) -> serde_json::Value {
    let mut body = serde_json::json!({
        "model": model,
        "instructions": prompt,
        "input": [{
            "role": "user",
            "content": [
                { "type": "input_text", "text": "Analyse l'image jointe selon les instructions." },
                { "type": "input_image", "image_url": format!("data:{mime_type};base64,{image_bytes_base64}") }
            ]
        }],
        "stream": true,
        "store": false,
    });
    if reasoning_effort != "default" {
        body["reasoning"] = serde_json::json!({ "effort": reasoning_effort });
    }
    if fast_mode {
        body["service_tier"] = serde_json::json!("priority");
    }
    body
}

fn response_request(
    state: &ChatGptState,
    session: &ChatGptSession,
    body: &serde_json::Value,
    timeout: Duration,
) -> reqwest::RequestBuilder {
    state
        .client
        .post(RESPONSES_URL)
        .bearer_auth(&session.access_token)
        .header("ChatGPT-Account-Id", &session.account_id)
        .header("Originator", "codex_cli_rs")
        .header("OpenAI-Beta", "responses=experimental")
        .header("Accept", "text/event-stream")
        .timeout(timeout)
        .json(body)
}

fn validate_image_mime_type(mime_type: &str) -> Result<(), String> {
    if matches!(
        mime_type,
        "image/jpeg" | "image/png" | "image/gif" | "image/webp"
    ) {
        return Ok(());
    }
    Err("Format d'image ChatGPT non pris en charge. Convertissez l'original en PNG.".to_string())
}

struct MultimodalCall<'a> {
    image_bytes_base64: &'a str,
    mime_type: &'a str,
    model: &'a str,
    fast_mode: bool,
    reasoning_effort: &'a str,
    prompt: Option<&'a str>,
    timeout: Duration,
}

impl MultimodalCall<'_> {
    fn request_body(&self) -> Result<serde_json::Value, String> {
        validate_image_payload(self.image_bytes_base64)?;
        validate_image_mime_type(self.mime_type)?;
        if !is_supported_model(self.model) {
            return Err(format!(
                "CHATGPT_REQUEST_REJECTED: Le modèle {} n'est pas pris en charge par cette version de Poneglyph Desktop. Mettez l'application à jour.",
                self.model.chars().take(100).collect::<String>()
            ));
        }
        if !matches!(
            self.reasoning_effort,
            "default" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
        ) {
            return Err("Niveau de raisonnement OpenAI invalide.".to_string());
        }
        let prompt = self
            .prompt
            .map(str::trim)
            .filter(|prompt| !prompt.is_empty() && prompt.len() <= 20000)
            .ok_or_else(|| "Prompt manquant ou invalide.".to_string())?;
        Ok(multimodal_request_body(
            self.image_bytes_base64,
            self.mime_type,
            self.model,
            self.fast_mode,
            self.reasoning_effort,
            prompt,
        ))
    }

    async fn run(&self, state: &ChatGptState) -> Result<(String, u64), String> {
        let request_body = self.request_body()?;
        let _slot = state.limiter.acquire().await;
        let session = refresh_session(state).await?;
        let started = Instant::now();
        let response = response_request(state, &session, &request_body, self.timeout)
            .send()
            .await
            .map_err(|_| {
                format!(
                    "CHATGPT_SERVICE_UNAVAILABLE: Appel ChatGPT {} impossible. Reprenez plus tard.",
                    self.model
                )
            })?;
        let status = response.status();
        let body = response.text().await.map_err(|_| {
            "CHATGPT_SERVICE_UNAVAILABLE: Réponse ChatGPT interrompue. Reprenez plus tard."
                .to_string()
        })?;
        if status.is_success() {
            return Ok((body, started.elapsed().as_millis() as u64));
        }
        if matches!(status.as_u16(), 401 | 403) {
            state.replace_session(&session, None)?;
        }
        // Only bounded error fields reach the UI, never the response body, OAuth tokens or image.
        let error_body =
            serde_json::from_str::<serde_json::Value>(&body).unwrap_or(serde_json::Value::Null);
        Err(chatgpt_response_error(
            status.as_u16(),
            &error_body,
            &[
                &session.access_token,
                session.refresh_token.as_deref().unwrap_or(""),
                &session.account_id,
            ],
        ))
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn run_chatgpt_page_ocr(
    image_bytes_base64: String,
    mime_type: String,
    model: String,
    fast_mode: bool,
    reasoning_effort: String,
    prompt: Option<String>,
    state: State<'_, ChatGptState>,
) -> Result<ChatGptOcrResponse, String> {
    let (body, elapsed_ms) = MultimodalCall {
        image_bytes_base64: &image_bytes_base64,
        mime_type: &mime_type,
        model: &model,
        fast_mode,
        reasoning_effort: &reasoning_effort,
        prompt: prompt.as_deref(),
        timeout: Duration::from_secs(180),
    }
    .run(&state)
    .await?;
    Ok(ChatGptOcrResponse {
        bubbles: parse_codex_response(&body)?,
        elapsed_ms,
        model,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn run_chatgpt_page_description(
    image_bytes_base64: String,
    mime_type: String,
    model: String,
    reasoning_effort: String,
    prompt: Option<String>,
    state: State<'_, ChatGptState>,
) -> Result<ChatGptTextResponse, String> {
    let (body, elapsed_ms) = MultimodalCall {
        image_bytes_base64: &image_bytes_base64,
        mime_type: &mime_type,
        model: &model,
        fast_mode: false,
        reasoning_effort: &reasoning_effort,
        prompt: prompt.as_deref(),
        timeout: Duration::from_secs(600),
    }
    .run(&state)
    .await?;
    Ok(ChatGptTextResponse {
        text: parse_codex_response_text(&body)?,
        elapsed_ms,
        model,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(access_token: &str, expires_in: u64) -> ChatGptSession {
        ChatGptSession {
            access_token: access_token.to_string(),
            refresh_token: Some("original-refresh-token".to_string()),
            account_id: "test-account".to_string(),
            email: Some("reader@example.com".to_string()),
            expires_at: Instant::now() + Duration::from_secs(expires_in),
        }
    }

    fn send(address: std::net::SocketAddr, request: &str) -> String {
        let mut stream = TcpStream::connect(address).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        response
    }

    #[test]
    fn stray_requests_do_not_end_the_login() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let login = std::thread::spawn(move || {
            wait_for_oauth_callback(&listener, "expected-state", Duration::from_secs(20))
        });

        // A speculative connection that never sends anything, then closes.
        drop(TcpStream::connect(address).unwrap());
        for stray in [
            "GET /favicon.ico HTTP/1.1\r\nHost: localhost\r\n\r\n",
            "GET /auth/callback?code=stolen&state=wrong HTTP/1.1\r\n\r\n",
            "GET /auth/callback?error=denied&state=wrong HTTP/1.1\r\n\r\n",
            "GET /other?code=stolen&state=expected-state HTTP/1.1\r\n\r\n",
        ] {
            assert!(send(address, stray).starts_with("HTTP/1.1 404"), "{stray}");
        }
        // The real request may arrive in several packets.
        let mut stream = TcpStream::connect(address).unwrap();
        stream
            .write_all(b"GET /auth/callback?code=a%2Fb&st")
            .unwrap();
        std::thread::sleep(Duration::from_millis(100));
        stream
            .write_all(b"ate=expected-state HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        assert!(response.starts_with("HTTP/1.1 200"));
        assert_eq!(login.join().unwrap(), Ok("a/b".to_string()));
    }

    #[test]
    fn a_refusal_or_a_timeout_ends_the_login() {
        assert_eq!(
            oauth_answer("/auth/callback?error=access_denied&state=s", "s"),
            Some(Err("Connexion ChatGPT refusée : access_denied".to_string()))
        );
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let expired = wait_for_oauth_callback(&listener, "s", Duration::from_millis(100));
        assert!(expired.unwrap_err().contains("expirée"));
    }

    #[test]
    fn the_authorization_url_carries_the_pkce_challenge() {
        let url = authorize_url("challenge", "state-value");
        let parameters: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert!(url
            .as_str()
            .starts_with("https://auth.openai.com/oauth/authorize?"));
        assert_eq!(parameters["redirect_uri"], REDIRECT_URI);
        assert_eq!(parameters["code_challenge"], "challenge");
        assert_eq!(parameters["code_challenge_method"], "S256");
        assert_eq!(parameters["state"], "state-value");
    }

    #[test]
    fn a_logout_during_a_refresh_wins() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let token_url = format!("http://{}/token", listener.local_addr().unwrap());
        let state = ChatGptState::default();
        *state.session().unwrap() = Some(session("expired-token", 0));

        let server_state = state.clone();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            let _ = stream.read(&mut request).unwrap();
            // The user logs out while the refresh is on its way.
            *server_state.session().unwrap() = None;
            let body = r#"{"access_token":"e30.eyJjaGF0Z3B0X2FjY291bnRfaWQiOiJ0ZXN0LWFjY291bnQifQ.signature","expires_in":3600}"#;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        let refreshed = tauri::async_runtime::block_on(refresh_session_at(&state, &token_url));
        server.join().unwrap();
        assert!(refreshed.is_err());
        assert!(state.session().unwrap().is_none());
    }

    #[test]
    fn a_rejected_old_token_does_not_close_a_newer_session() {
        let state = ChatGptState::default();
        *state.session().unwrap() = Some(session("new-token", 3600));
        assert!(!state
            .replace_session(&session("old-token", 0), None)
            .unwrap());
        assert!(state.session().unwrap().is_some());
        assert!(state
            .replace_session(&session("new-token", 0), None)
            .unwrap());
        assert!(state.session().unwrap().is_none());
    }

    #[test]
    fn calls_wait_for_a_free_slot_in_the_window() {
        let limiter = CallLimiter::new(1, 2, Duration::from_millis(300));
        tauri::async_runtime::block_on(async {
            let started = Instant::now();
            drop(limiter.acquire().await);
            drop(limiter.acquire().await);
            assert!(started.elapsed() < Duration::from_millis(250));
            drop(limiter.acquire().await);
            assert!(started.elapsed() >= Duration::from_millis(290));
        });
    }

    #[test]
    fn only_known_model_families_are_called() {
        for model in ["gpt-5.6-luna", "gpt-5.6-terra", "gpt-6-astra", "gpt-6"] {
            assert!(is_supported_model(model), "{model}");
        }
        for model in ["", "gpt-4o", "gpt-50", "o3-pro", "gpt-5 luna", "gpt-5/../x"] {
            assert!(!is_supported_model(model), "{model}");
        }
    }

    #[test]
    fn the_page_never_receives_the_account_identifier() {
        let status = serde_json::to_value(auth_status(Some(&session("token", 3600)))).unwrap();
        assert_eq!(status["connected"], true);
        assert_eq!(status["email"], "reader@example.com");
        assert!(!status.to_string().contains("test-account"));
    }

    #[test]
    fn reads_jwt_claims() {
        let claims = jwt_claims("e30.eyJlbWFpbCI6InRlc3RAZXhhbXBsZS5jb20ifQ.signature").unwrap();
        assert_eq!(claims["email"], "test@example.com");
        assert!(jwt_claims("not-a-token").is_err());
    }

    #[test]
    fn maps_openai_service_tier_and_reasoning_effort() {
        let fast = multimodal_request_body(
            "aGVsbG8=",
            "image/png",
            "gpt-5.6-terra",
            true,
            "high",
            "prompt",
        );
        let standard = multimodal_request_body(
            "aGVsbG8=",
            "image/png",
            "gpt-5.6-luna",
            false,
            "low",
            "prompt",
        );
        let automatic = multimodal_request_body(
            "aGVsbG8=",
            "image/png",
            "gpt-5.6-sol",
            false,
            "default",
            "prompt",
        );
        assert_eq!(fast["model"], "gpt-5.6-terra");
        assert_eq!(fast["service_tier"], "priority");
        assert_eq!(fast["reasoning"]["effort"], "high");
        assert!(standard.get("service_tier").is_none());
        assert!(automatic.get("service_tier").is_none());
        assert_eq!(standard["reasoning"]["effort"], "low");
        assert!(automatic.get("reasoning").is_none());
    }

    #[test]
    fn chatgpt_rejects_unconverted_avif_before_sending_a_request() {
        for mime_type in ["image/jpeg", "image/png", "image/gif", "image/webp"] {
            assert!(validate_image_mime_type(mime_type).is_ok());
        }
        assert!(validate_image_mime_type("image/avif").is_err());
        assert!(validate_image_mime_type("application/octet-stream").is_err());
    }

    #[test]
    fn astra_description_request_uses_high_reasoning_and_original_bytes() {
        let body = multimodal_request_body(
            "b3JpZ2luYWw=",
            "image/png",
            "gpt-6-astra",
            false,
            "high",
            "page_description",
        );
        assert_eq!(body["model"], "gpt-6-astra");
        assert_eq!(body["instructions"], "page_description");
        assert_eq!(body["reasoning"]["effort"], "high");
        assert_eq!(
            body["input"][0]["content"][1]["image_url"],
            "data:image/png;base64,b3JpZ2luYWw="
        );
        assert_eq!(body["store"], false);
        assert_eq!(body["stream"], true);
        assert!(body.get("api_key").is_none());
    }

    #[test]
    fn multimodal_request_uses_the_existing_chatgpt_oauth_session() {
        let state = ChatGptState::default();
        let session = ChatGptSession {
            access_token: "test-oauth-token".to_string(),
            refresh_token: Some("test-refresh-token".to_string()),
            account_id: "test-account".to_string(),
            email: None,
            expires_at: Instant::now() + Duration::from_secs(600),
        };
        *state.session.lock().unwrap() = Some(session.clone());
        let reused = tauri::async_runtime::block_on(refresh_session(&state)).unwrap();
        assert_eq!(reused.access_token, session.access_token);
        let body = multimodal_request_body(
            "aGVsbG8=",
            "image/png",
            "gpt-6-astra",
            false,
            "high",
            "prompt",
        );
        let request = response_request(&state, &reused, &body, Duration::from_secs(600))
            .build()
            .unwrap();
        assert_eq!(
            request.url().as_str(),
            "https://chatgpt.com/backend-api/codex/responses"
        );
        assert_eq!(
            request.headers()["authorization"],
            "Bearer test-oauth-token"
        );
        assert_eq!(request.headers()["ChatGPT-Account-Id"], "test-account");
        assert!(!request.headers().contains_key("api-key"));
        assert_eq!(request.headers()["Accept"], "text/event-stream");
    }

    #[test]
    fn parallel_pages_share_one_rotated_oauth_token() {
        // This endpoint serves exactly one refresh. A second attempt cannot succeed.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let token_url = format!("http://{}/token", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(Instant::now() < deadline, "refresh request never arrived");
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(error) => panic!("test server failed: {error}"),
                }
            };
            // Windows sockets inherit the non-blocking mode of their listener.
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 2048];
            loop {
                let size = stream.read(&mut buffer).unwrap();
                assert!(size > 0);
                request.extend_from_slice(&buffer[..size]);
                let headers = String::from_utf8_lossy(&request);
                if let Some(end) = headers.find("\r\n\r\n") {
                    let content_length = headers[..end]
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|length| length.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if request.len() >= end + 4 + content_length {
                        break;
                    }
                }
            }
            assert!(String::from_utf8_lossy(&request).contains("original-refresh-token"));
            let body = serde_json::json!({
                "access_token": "e30.eyJjaGF0Z3B0X2FjY291bnRfaWQiOiJ0ZXN0LWFjY291bnQifQ.signature",
                "refresh_token": "rotated-refresh-token", "expires_in": 3600
            })
            .to_string();
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        let state = ChatGptState {
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap(),
            ..ChatGptState::default()
        };
        *state.session.lock().unwrap() = Some(ChatGptSession {
            access_token: "expired-token".to_string(),
            refresh_token: Some("original-refresh-token".to_string()),
            account_id: "test-account".to_string(),
            email: None,
            expires_at: Instant::now(),
        });
        tauri::async_runtime::block_on(async {
            let calls: Vec<_> = (0..3)
                .map(|_| {
                    let state = state.clone();
                    let token_url = token_url.clone();
                    tauri::async_runtime::spawn(async move {
                        refresh_session_at(&state, &token_url).await
                    })
                })
                .collect();
            for call in calls {
                let session = call
                    .await
                    .unwrap()
                    .expect("concurrent pages must reuse the first refresh");
                assert_eq!(
                    session.refresh_token.as_deref(),
                    Some("rotated-refresh-token")
                );
                assert_eq!(session.account_id, "test-account");
                assert!(session.expires_at > Instant::now() + Duration::from_secs(60));
            }
        });
        server.join().unwrap();
    }

    #[test]
    fn returns_raw_description_text_from_codex_responses() {
        let text = r#"{"content":"Luffy attaque.","metadata":{"arc":"","characters":["Luffy"]}}"#;
        let event = serde_json::json!({"type": "response.completed", "response": {
            "status": "completed", "output": [{"type": "message", "content": [{"type": "output_text", "text": text}]}]
        }});
        let body = format!("data: {event}\n\ndata: [DONE]\n");
        assert_eq!(parse_codex_response_text(&body).unwrap(), text);
    }

    #[test]
    fn rejects_failed_or_incomplete_streams_even_after_output_text_done() {
        for status in ["failed", "incomplete", "cancelled"] {
            let body = format!("data: {{\"type\":\"response.output_text.done\",\"text\":\"{{}}\"}}\n\ndata: {{\"type\":\"response.completed\",\"response\":{{\"status\":\"{status}\"}}}}\n");
            assert!(parse_codex_response_text(&body).is_err());
        }
        let quota = r#"data: {"type":"response.failed","response":{"error":{"code":"usage_limit_reached"}}}"#;
        assert!(parse_codex_response_text(quota)
            .unwrap_err()
            .starts_with("CHATGPT_QUOTA_EXCEEDED"));
        assert!(chatgpt_service_error(429, "").starts_with("CHATGPT_QUOTA_EXCEEDED"));
        assert!(chatgpt_service_error(403, "").starts_with("CHATGPT_AUTH_REQUIRED"));
    }

    #[test]
    fn exposes_codex_bad_request_reason_and_parameter() {
        let missing_instructions = serde_json::json!({ "detail": "Instructions are required" });
        let message = chatgpt_response_error(400, &missing_instructions, &[]);
        assert!(message.starts_with("CHATGPT_REQUEST_REJECTED"));
        assert!(message.contains("HTTP 400"));
        assert!(message.contains("Instructions are required"));
        let unsupported = serde_json::json!({ "error": {
            "message": "Unsupported parameter: service_tier", "code": "unsupported_parameter", "param": "service_tier"
        }});
        let message = chatgpt_response_error(400, &unsupported, &[]);
        assert!(message.contains("Unsupported parameter: service_tier"));
        assert!(message.contains("Paramètre : service_tier"));
    }

    #[test]
    fn codex_error_diagnostics_are_bounded_and_redact_secrets() {
        let payload = serde_json::json!({ "error": { "message":
            format!("Rejected token-secret refresh-secret account-secret Bearer unknown-token data:image/jpeg;base64,{} {}", "A".repeat(500), "x ".repeat(1000))
        }});
        let message = chatgpt_response_error(
            400,
            &payload,
            &["token-secret", "refresh-secret", "account-secret"],
        );
        for forbidden in [
            "token-secret",
            "refresh-secret",
            "account-secret",
            "unknown-token",
            "base64,",
        ] {
            assert!(!message.contains(forbidden));
        }
        assert!(message.len() < 800);
        let message = chatgpt_response_error(400, &serde_json::Value::Null, &[]);
        assert!(message.starts_with("CHATGPT_REQUEST_REJECTED"));
    }

    #[test]
    fn parses_and_validates_chatgpt_ocr_json_from_sse() {
        let body = concat!(
            "event: response.output_text.done\n",
            "data: {\"type\":\"response.output_text.done\",\"text\":\"{\\\"bubbles\\\":[{\\\"content\\\":\\\"Bonjour !\\\",\\\"bbox\\\":[10,20,300,180]}]}\"}\n\n",
            "data: [DONE]\n"
        );
        let bubbles = parse_codex_response(body).expect("valid OCR SSE");
        assert_eq!(bubbles.len(), 1);
        assert_eq!(bubbles[0].content, "Bonjour !");
        assert_eq!(bubbles[0].bbox, [10, 20, 300, 180]);
    }

    #[test]
    fn rejects_out_of_bounds_chatgpt_boxes() {
        let body =
            r#"{"output_text":"{\"bubbles\":[{\"content\":\"Non\",\"bbox\":[0,0,1001,20]}]}"}"#;
        assert!(parse_codex_response(body).is_err());
    }
}
