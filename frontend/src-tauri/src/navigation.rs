//! Which pages may live in the window, and where every other link goes.

use crate::platform;
use std::time::Duration;
use tauri::{webview::NewWindowResponse, AppHandle, Manager, Url, WebviewWindowBuilder};

pub const MAIN_WINDOW: &str = "main";
const PRODUCTION_ORIGIN: &str = "https://poneglyph.fr";
const LOCAL_ORIGIN: &str = "http://localhost:3000";
const LOCAL_API_HEALTH_URL: &str = "http://localhost:3001/";

/// Local origins exist only in development builds, here and in capabilities/development.json.
pub const LOCAL_ORIGIN_ENABLED: bool = cfg!(debug_assertions);

fn is_app_url(url: &Url, local_origin: bool) -> bool {
    match url.scheme() {
        "tauri" => true,
        "about" => url.path() == "blank",
        // A blob belongs to the page that created it: check that page.
        "blob" => Url::parse(url.path()).is_ok_and(|inner| is_app_url(&inner, local_origin)),
        scheme @ ("http" | "https") => match (url.host_str(), url.port()) {
            (Some("tauri.localhost"), None) => true,
            (Some("poneglyph.fr" | "www.poneglyph.fr"), None) => scheme == "https",
            (Some("localhost" | "127.0.0.1"), Some(3000)) => local_origin && scheme == "http",
            _ => false,
        },
        _ => false,
    }
}

fn is_external_link(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "mailto")
}

fn open_external(url: &Url) {
    if !is_external_link(url) {
        return;
    }
    if let Err(err) = platform::open_in_browser(url.as_str()) {
        eprintln!("[Poneglyph] {err}");
    }
}

pub fn create_main_window(app: &AppHandle) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_WINDOW)
        .expect("tauri.conf.json must describe the main window");
    WebviewWindowBuilder::from_config(app, config)?
        .on_navigation(|url| {
            let allowed = is_app_url(url, LOCAL_ORIGIN_ENABLED);
            if !allowed {
                open_external(url);
            }
            allowed
        })
        // Without a handler the web view silently drops every target="_blank" link.
        .on_new_window(|url, _features| {
            open_external(&url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

fn normalize_path(path: Option<String>) -> Result<String, String> {
    let raw_path = path.unwrap_or_default();
    let trimmed = raw_path.trim();
    if trimmed.contains("://") || trimmed.starts_with("//") || trimmed.contains('\\') {
        return Err("Chemin de navigation invalide.".to_string());
    }
    Ok(format!("/{}", trimmed.strip_prefix('/').unwrap_or(trimmed)))
}

fn origin_for_target(target: &str, local_origin: bool) -> Result<&'static str, String> {
    match target {
        "production" => Ok(PRODUCTION_ORIGIN),
        "local" if local_origin => Ok(LOCAL_ORIGIN),
        "local" => Err(
            "Le mode localhost est réservé aux versions de développement de l'application."
                .to_string(),
        ),
        _ => Err("Site cible inconnu.".to_string()),
    }
}

async fn ensure_reachable(origin: &str) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::limited(4))
        .build()
        .map_err(|err| err.to_string())?;
    let response = client.get(origin).send().await.map_err(|err| {
        if origin == LOCAL_ORIGIN {
            "localhost:3000 ne répond pas. Lancez d'abord npm run dev.".to_string()
        } else {
            format!("Impossible de joindre poneglyph.fr : {err}")
        }
    })?;
    if !response.status().is_success() {
        return Err(format!("Le site répond HTTP {}.", response.status()));
    }
    if origin != LOCAL_ORIGIN {
        return Ok(());
    }

    let response = client
        .get(LOCAL_API_HEALTH_URL)
        .header("Origin", LOCAL_ORIGIN)
        .send()
        .await
        .map_err(|_| {
            "localhost:3001 ne répond pas. Lancez aussi l'API : cd backend && npm run dev."
                .to_string()
        })?;
    if !response.status().is_success() {
        return Err(format!("L'API locale répond HTTP {}.", response.status()));
    }
    let cors_origin = response
        .headers()
        .get("access-control-allow-origin")
        .and_then(|value| value.to_str().ok());
    if matches!(cors_origin, Some("*" | LOCAL_ORIGIN)) {
        Ok(())
    } else {
        Err("L'API locale n'autorise pas localhost:3000. Ajoutez http://localhost:3000 à ALLOWED_ORIGINS.".to_string())
    }
}

#[tauri::command]
pub async fn switch_frontend_origin(
    target: String,
    path: Option<String>,
    app_handle: AppHandle,
) -> Result<(), String> {
    let origin = origin_for_target(&target, LOCAL_ORIGIN_ENABLED)?;
    let path = normalize_path(path)?;
    ensure_reachable(origin).await?;
    let url = Url::parse(&format!("{origin}{path}"))
        .map_err(|err| format!("Adresse invalide : {err}"))?;
    app_handle
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "Fenêtre principale introuvable.".to_string())?
        .navigate(url)
        .map_err(|err| format!("Navigation impossible : {err}"))
}

#[cfg(test)]
mod tests {
    use super::{is_app_url, is_external_link, normalize_path, origin_for_target};
    use tauri::Url;

    fn url(value: &str) -> Url {
        Url::parse(value).unwrap()
    }

    #[test]
    fn only_the_site_stays_in_the_window() {
        for allowed in [
            "https://poneglyph.fr/one-piece/dashboard",
            "https://www.poneglyph.fr/",
            "http://tauri.localhost/",
            "tauri://localhost/index.html",
            "blob:https://poneglyph.fr/3f0c",
            "about:blank",
        ] {
            assert!(is_app_url(&url(allowed), false), "{allowed}");
        }
        for refused in [
            "http://poneglyph.fr/",
            "https://poneglyph.fr.attacker.example/",
            "https://attacker.example/poneglyph.fr",
            "https://poneglyph.fr:8443/",
            "https://aistudio.google.com/apikey",
            "blob:https://attacker.example/3f0c",
            "file:///C:/Windows/win.ini",
            "data:text/html,hello",
        ] {
            assert!(!is_app_url(&url(refused), false), "{refused}");
        }
    }

    #[test]
    fn local_origins_exist_only_in_development_builds() {
        for local in ["http://localhost:3000/", "http://127.0.0.1:3000/admin"] {
            assert!(is_app_url(&url(local), true));
            assert!(!is_app_url(&url(local), false));
        }
        assert!(!is_app_url(&url("http://localhost:3001/"), true));
        assert_eq!(
            origin_for_target("local", true).unwrap(),
            "http://localhost:3000"
        );
        assert!(origin_for_target("local", false)
            .unwrap_err()
            .contains("développement"));
        assert_eq!(
            origin_for_target("production", false).unwrap(),
            "https://poneglyph.fr"
        );
        assert!(origin_for_target("https://attacker.example", true).is_err());
    }

    #[test]
    fn only_harmless_schemes_reach_the_system_browser() {
        assert!(is_external_link(&url("https://aistudio.google.com/apikey")));
        assert!(is_external_link(&url("mailto:contact@poneglyph.fr")));
        for refused in [
            "file:///C:/Windows/system32/calc.exe",
            "ms-settings:about",
            "javascript:alert(1)",
        ] {
            assert!(!is_external_link(&url(refused)), "{refused}");
        }
    }

    #[test]
    fn navigation_paths_stay_relative() {
        assert_eq!(normalize_path(None).unwrap(), "/");
        assert_eq!(normalize_path(Some(" ".into())).unwrap(), "/");
        assert_eq!(
            normalize_path(Some("chapter/1".into())).unwrap(),
            "/chapter/1"
        );
        assert_eq!(
            normalize_path(Some("/chapter/1?p=2".into())).unwrap(),
            "/chapter/1?p=2"
        );
        for refused in [
            "https://attacker.example",
            "//attacker.example",
            "\\attacker",
        ] {
            assert!(normalize_path(Some(refused.into())).is_err());
        }
    }
}
