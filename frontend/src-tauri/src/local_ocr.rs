//! Commands the web page uses to drive the local OCR models.
//!
//! The Python server owns the model statuses and results: fields this shell does not
//! interpret pass through `details` unchanged.

use crate::backend_process::LocalBackendState;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, State};

const MAX_IMAGE_BASE64_BYTES: usize = 28 * 1024 * 1024;

const BBOX: &str = "bbox";
const BASE: &str = "base";
const SURYA: &str = "surya";
const SURYA_BBOX: &str = "surya_bbox";
const MODEL_KEYS: [&str; 4] = [BBOX, BASE, SURYA, SURYA_BBOX];
const PAGE_MODEL_KEYS: [&str; 2] = [BBOX, SURYA_BBOX];

#[derive(Debug, Deserialize, Serialize)]
pub struct Bubble {
    pub content: String,
    pub bbox: [i64; 4],
}

#[derive(Debug, Default, Deserialize, Serialize)]
pub struct LocalModelStatus {
    installed: bool,
    loaded: bool,
    loading: bool,
    ready: bool,
    model_dir: String,
    error: Option<String>,
    integrity_error: Option<String>,
    #[serde(flatten)]
    details: Map<String, Value>,
}

impl LocalModelStatus {
    fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Self::default()
        }
    }

    fn with_visible_error(mut self) -> Self {
        self.error = self.integrity_error.clone().or(self.error);
        self
    }
}

#[derive(Debug, Default, Deserialize, Serialize)]
pub struct DownloadResponse {
    ok: bool,
    model_dir: String,
    started: Option<bool>,
    download: Option<Value>,
    error: Option<String>,
}

#[derive(Debug, Default, Deserialize, Serialize)]
pub struct HealthcheckResponse {
    ok: bool,
    python_available: bool,
    torch_available: bool,
    port: Option<u16>,
    log_path: Option<String>,
    error: Option<String>,
    #[serde(flatten)]
    details: Map<String, Value>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PageOcrResponse {
    bubbles: Vec<Bubble>,
    #[serde(flatten)]
    details: Map<String, Value>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct BubbleOcrResponse {
    text: String,
    #[serde(flatten)]
    details: Map<String, Value>,
}

/// Without a prompt the server uses the one the model was trained with.
#[derive(Serialize)]
struct OcrRequest<'a> {
    image_bytes_base64: &'a str,
    prompt: Option<&'a str>,
}

fn known_key(model_key: Option<&str>, allowed: &[&'static str]) -> Result<&'static str, String> {
    let requested = model_key.unwrap_or(BBOX);
    allowed
        .iter()
        .copied()
        .find(|key| *key == requested)
        .ok_or_else(|| format!("Modèle local inconnu pour cette opération : {requested}"))
}

pub fn validate_image_payload(image_bytes_base64: &str) -> Result<(), String> {
    if image_bytes_base64.is_empty() {
        return Err("Image OCR vide.".to_string());
    }
    if image_bytes_base64.len() > MAX_IMAGE_BASE64_BYTES {
        return Err("Image OCR trop volumineuse (20 Mio maximum).".to_string());
    }
    Ok(())
}

async fn model_status(
    model_key: &str,
    state: &LocalBackendState,
    app: &AppHandle,
) -> Result<LocalModelStatus, String> {
    let port = match state.ensure_started(app).await {
        Ok(port) => port,
        Err(error) => return Ok(LocalModelStatus::failed(error)),
    };
    state
        .get::<LocalModelStatus>(port, &format!("/model/status?model_key={model_key}"))
        .await
        .map(LocalModelStatus::with_visible_error)
}

async fn load_model(
    model_key: &str,
    state: &LocalBackendState,
    app: &AppHandle,
) -> Result<LocalModelStatus, String> {
    let port = state.ensure_started(app).await?;
    Ok(state
        .post::<LocalModelStatus>(port, &format!("/model/load?model_key={model_key}"))
        .await
        .map_or_else(
            LocalModelStatus::failed,
            LocalModelStatus::with_visible_error,
        ))
}

async fn download_model(
    model_key: &str,
    state: &LocalBackendState,
    app: &AppHandle,
) -> Result<DownloadResponse, String> {
    let port = state.ensure_started(app).await?;
    Ok(state
        .post(port, &format!("/model/download?model_key={model_key}"))
        .await
        .unwrap_or_else(|error| DownloadResponse {
            error: Some(error),
            ..DownloadResponse::default()
        }))
}

async fn run_bubble_ocr(
    model_key: &str,
    image_bytes_base64: &str,
    prompt: Option<&str>,
    state: &LocalBackendState,
    app: &AppHandle,
) -> Result<BubbleOcrResponse, String> {
    validate_image_payload(image_bytes_base64)?;
    let port = state.ensure_started(app).await?;
    let request = OcrRequest {
        image_bytes_base64,
        prompt,
    };
    state
        .post_json(port, &format!("/ocr/text?model_key={model_key}"), &request)
        .await
}

#[tauri::command]
pub async fn healthcheck_local_backend(
    state: State<'_, LocalBackendState>,
    app_handle: AppHandle,
) -> Result<HealthcheckResponse, String> {
    let port = match state.ensure_started(&app_handle).await {
        Ok(port) => port,
        Err(error) => {
            return Ok(HealthcheckResponse {
                error: Some(error),
                log_path: state.log_path(),
                ..HealthcheckResponse::default()
            })
        }
    };
    let mut health: HealthcheckResponse = state.get(port, "/health").await?;
    health.port = Some(port);
    health.log_path = state.log_path();
    Ok(health)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_local_model_status(
    model_key: Option<String>,
    state: State<'_, LocalBackendState>,
    app_handle: AppHandle,
) -> Result<LocalModelStatus, String> {
    let model_key = known_key(model_key.as_deref(), &MODEL_KEYS)?;
    model_status(model_key, &state, &app_handle).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn load_local_model(
    model_key: Option<String>,
    state: State<'_, LocalBackendState>,
    app_handle: AppHandle,
) -> Result<LocalModelStatus, String> {
    let model_key = known_key(model_key.as_deref(), &MODEL_KEYS)?;
    load_model(model_key, &state, &app_handle).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn download_local_model(
    model_key: Option<String>,
    state: State<'_, LocalBackendState>,
    app_handle: AppHandle,
) -> Result<DownloadResponse, String> {
    let model_key = known_key(model_key.as_deref(), &MODEL_KEYS)?;
    download_model(model_key, &state, &app_handle).await
}

/// Without a key, releases every model.
#[tauri::command(rename_all = "snake_case")]
pub async fn unload_local_ocr_models(
    model_key: Option<String>,
    state: State<'_, LocalBackendState>,
    app_handle: AppHandle,
) -> Result<Value, String> {
    let path = match model_key.as_deref() {
        Some(key) => format!(
            "/model/unload?model_key={}",
            known_key(Some(key), &MODEL_KEYS)?
        ),
        None => "/model/unload".to_string(),
    };
    let port = state.ensure_started(&app_handle).await?;
    state.post(port, &path).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn run_local_ocr(
    image_bytes_base64: String,
    model_key: Option<String>,
    prompt: Option<String>,
    state: State<'_, LocalBackendState>,
    app_handle: AppHandle,
) -> Result<PageOcrResponse, String> {
    validate_image_payload(&image_bytes_base64)?;
    let model_key = known_key(model_key.as_deref(), &PAGE_MODEL_KEYS)?;
    let port = state.ensure_started(&app_handle).await?;
    let request = OcrRequest {
        image_bytes_base64: &image_bytes_base64,
        prompt: prompt.as_deref(),
    };
    state
        .post_json(port, &format!("/ocr?model_key={model_key}"), &request)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn run_local_text_ocr(
    image_bytes_base64: String,
    prompt: Option<String>,
    state: State<'_, LocalBackendState>,
    app_handle: AppHandle,
) -> Result<BubbleOcrResponse, String> {
    run_bubble_ocr(
        BASE,
        &image_bytes_base64,
        prompt.as_deref(),
        &state,
        &app_handle,
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn run_local_surya_ocr(
    image_bytes_base64: String,
    prompt: Option<String>,
    state: State<'_, LocalBackendState>,
    app_handle: AppHandle,
) -> Result<BubbleOcrResponse, String> {
    run_bubble_ocr(
        SURYA,
        &image_bytes_base64,
        prompt.as_deref(),
        &state,
        &app_handle,
    )
    .await
}

// Single-model variants, kept for one release: the web client deployed before 1.1.0 calls them.
macro_rules! single_model_command {
    ($name:ident, $action:ident, $model_key:expr, $response:ty) => {
        #[tauri::command]
        pub async fn $name(
            state: State<'_, LocalBackendState>,
            app_handle: AppHandle,
        ) -> Result<$response, String> {
            $action($model_key, &state, &app_handle).await
        }
    };
}

single_model_command!(
    get_local_text_model_status,
    model_status,
    BASE,
    LocalModelStatus
);
single_model_command!(
    get_local_surya_model_status,
    model_status,
    SURYA,
    LocalModelStatus
);
single_model_command!(load_local_text_model, load_model, BASE, LocalModelStatus);
single_model_command!(load_local_surya_model, load_model, SURYA, LocalModelStatus);
single_model_command!(
    download_local_text_model,
    download_model,
    BASE,
    DownloadResponse
);
single_model_command!(
    download_local_surya_model,
    download_model,
    SURYA,
    DownloadResponse
);

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn model_keys_are_a_closed_list() {
        assert_eq!(known_key(None, &MODEL_KEYS), Ok(BBOX));
        assert_eq!(
            known_key(Some("surya_bbox"), &PAGE_MODEL_KEYS),
            Ok(SURYA_BBOX)
        );
        assert!(known_key(Some("base"), &PAGE_MODEL_KEYS).is_err());
        assert!(known_key(Some("../secret"), &MODEL_KEYS).is_err());
        assert!(known_key(Some("base&x=1"), &MODEL_KEYS).is_err());
    }

    #[test]
    fn image_payloads_are_bounded() {
        assert!(validate_image_payload("aGVsbG8=").is_ok());
        assert!(validate_image_payload("").is_err());
        assert!(validate_image_payload(&"A".repeat(MAX_IMAGE_BASE64_BYTES + 1)).is_err());
    }

    #[test]
    fn an_absent_prompt_stays_absent() {
        let request = OcrRequest {
            image_bytes_base64: "aGVsbG8=",
            prompt: None,
        };
        assert!(serde_json::to_value(request).unwrap()["prompt"].is_null());
    }

    #[test]
    fn server_fields_reach_the_page_unchanged() {
        let status: LocalModelStatus = serde_json::from_value(json!({
            "installed": true, "loaded": true, "loading": false, "ready": true, "model_dir": "m",
            "error": null, "integrity_error": null, "optimized_engine_error": "kernel absent",
            "last_inference_error": "bad crop", "download": { "active": false }
        }))
        .unwrap();
        let status = serde_json::to_value(status.with_visible_error()).unwrap();
        assert_eq!(status["ready"], true);
        assert_eq!(status["optimized_engine_error"], "kernel absent");
        assert_eq!(status["last_inference_error"], "bad crop");
        assert_eq!(status["download"]["active"], false);

        let result: BubbleOcrResponse = serde_json::from_value(json!({
            "text": "Aa !!", "artifact_revision": "pinned", "max_new_tokens": 128, "truncated": null
        }))
        .unwrap();
        let result = serde_json::to_value(result).unwrap();
        assert_eq!(result["text"], "Aa !!");
        assert_eq!(result["artifact_revision"], "pinned");
        assert_eq!(result["max_new_tokens"], 128);
        assert!(result["truncated"].is_null());
    }

    #[test]
    fn an_integrity_error_is_the_visible_error() {
        let status = LocalModelStatus {
            integrity_error: Some("SHA256 invalide".to_string()),
            error: Some("autre".to_string()),
            ..LocalModelStatus::default()
        };
        assert_eq!(
            status.with_visible_error().error.as_deref(),
            Some("SHA256 invalide")
        );
    }
}
