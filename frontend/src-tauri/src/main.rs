#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend_process;
mod chatgpt;
mod local_ocr;
mod navigation;
mod platform;

#[cfg(test)]
include!("command_names.rs");

use backend_process::LocalBackendState;
use chatgpt::ChatGptState;
use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Contract between the web client and this shell. Raise it when a command, an argument or
/// a result changes, and describe the change in documentation/desktop.md.
/// Protocol 1 is the 1.0.x series, which has no `get_desktop_info` command.
const PROTOCOL_VERSION: u32 = 2;

#[derive(Debug, Serialize)]
struct DesktopInfo {
    app_version: String,
    protocol_version: u32,
    local_origin_enabled: bool,
}

#[tauri::command]
fn get_desktop_info(app_handle: AppHandle) -> DesktopInfo {
    DesktopInfo {
        app_version: app_handle.package_info().version.to_string(),
        protocol_version: PROTOCOL_VERSION,
        local_origin_enabled: navigation::LOCAL_ORIGIN_ENABLED,
    }
}

fn main() {
    let context = tauri::generate_context!();
    let window_title = context
        .config()
        .app
        .windows
        .first()
        .map_or("", |window| window.title.as_str());
    // A development build may run next to the installed application.
    if !cfg!(debug_assertions)
        && !platform::claim_single_instance(&context.config().identifier, window_title)
    {
        return;
    }

    let app = tauri::Builder::default()
        .manage(LocalBackendState::default())
        .manage(ChatGptState::default())
        .setup(|app| {
            #[cfg(debug_assertions)]
            app.add_capability(include_str!("../capabilities/development.json"))?;
            navigation::create_main_window(app.handle())?;

            let state = app.state::<LocalBackendState>().inner().clone();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Err(err) = state.ensure_started(&handle).await {
                    eprintln!("[Poneglyph] {err}");
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_info,
            local_ocr::healthcheck_local_backend,
            local_ocr::get_local_model_status,
            local_ocr::load_local_model,
            local_ocr::download_local_model,
            local_ocr::unload_local_ocr_models,
            local_ocr::run_local_ocr,
            local_ocr::run_local_text_ocr,
            local_ocr::run_local_surya_ocr,
            local_ocr::get_local_text_model_status,
            local_ocr::get_local_surya_model_status,
            local_ocr::load_local_text_model,
            local_ocr::load_local_surya_model,
            local_ocr::download_local_text_model,
            local_ocr::download_local_surya_model,
            navigation::switch_frontend_origin,
            chatgpt::chatgpt_login,
            chatgpt::get_chatgpt_auth_status,
            chatgpt::chatgpt_logout,
            chatgpt::run_chatgpt_page_ocr,
            chatgpt::run_chatgpt_page_description
        ])
        .build(context)
        .expect("error while building Tauri application");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            app_handle.state::<LocalBackendState>().shutdown();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::COMMANDS;
    use serde_json::Value;
    use std::collections::BTreeSet;

    fn parse(json: &str) -> Value {
        serde_json::from_str(json).unwrap()
    }

    fn strings(value: &Value) -> BTreeSet<String> {
        value
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item.as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn pages_get_exactly_the_declared_commands_and_no_core_plugin() {
        let expected: BTreeSet<String> = COMMANDS
            .iter()
            .map(|command| format!("allow-{}", command.replace('_', "-")))
            .collect();
        for capability in [
            include_str!("../capabilities/default.json"),
            include_str!("../capabilities/development.json"),
        ] {
            assert_eq!(strings(&parse(capability)["permissions"]), expected);
        }
    }

    #[test]
    fn released_builds_trust_only_the_production_site() {
        let capability = parse(include_str!("../capabilities/default.json"));
        assert_eq!(
            strings(&capability["remote"]["urls"]),
            BTreeSet::from([
                "https://poneglyph.fr/**".to_string(),
                "https://www.poneglyph.fr/**".to_string()
            ])
        );
        assert_eq!(capability["local"], false);
        // Only listed capabilities are compiled in: the development one is added at runtime.
        let config = parse(include_str!("../tauri.conf.json"));
        let security = &config["app"]["security"];
        assert_eq!(
            strings(&security["capabilities"]),
            BTreeSet::from(["poneglyph-desktop".to_string()])
        );
        assert_eq!(config["app"]["withGlobalTauri"], false);
        assert!(security["csp"]
            .as_str()
            .unwrap()
            .contains("object-src 'none'"));
    }
}
