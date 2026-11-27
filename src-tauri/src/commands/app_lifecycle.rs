use std::sync::atomic::{AtomicBool, Ordering};

static EXIT_CONFIRMED: AtomicBool = AtomicBool::new(false);

#[must_use]
pub fn is_exit_confirmed() -> bool {
    EXIT_CONFIRMED.load(Ordering::SeqCst)
}

pub fn set_exit_confirmed(confirmed: bool) {
    EXIT_CONFIRMED.store(confirmed, Ordering::SeqCst);
}

#[must_use]
pub fn has_updater_config(config: &tauri::Config) -> bool {
    config.plugins.0.get("updater").is_some_and(|v| {
        let pubkey = v
            .get("pubkey")
            .and_then(|p| p.as_str())
            .unwrap_or("")
            .trim();
        let endpoints = v.get("endpoints").and_then(|e| e.as_array());
        !pubkey.is_empty() && endpoints.is_some_and(|arr| !arr.is_empty())
    })
}

#[tauri::command]
pub fn is_updater_configured(app_handle: tauri::AppHandle) -> bool {
    has_updater_config(app_handle.config())
}

#[tauri::command]
pub fn set_update_exit_bypass(enabled: bool) {
    set_exit_confirmed(enabled);
}

#[tauri::command]
pub fn restart_app(app_handle: tauri::AppHandle) {
    set_exit_confirmed(true);
    app_handle.restart();
}

#[tauri::command]
pub fn exit_app(app_handle: tauri::AppHandle) {
    set_exit_confirmed(true);
    app_handle.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_exit_confirmed_flag_toggle() {
        set_exit_confirmed(false);
        assert!(!is_exit_confirmed());
        set_exit_confirmed(true);
        assert!(is_exit_confirmed());
        set_exit_confirmed(false);
    }

    #[test]
    fn test_set_update_exit_bypass_toggles_exit_confirmed() {
        set_update_exit_bypass(false);
        assert!(!is_exit_confirmed());
        set_update_exit_bypass(true);
        assert!(is_exit_confirmed());
        set_update_exit_bypass(false);
        assert!(!is_exit_confirmed());
    }

    #[test]
    fn test_has_updater_config_validation() {
        let empty = tauri::Config::default();
        assert!(!has_updater_config(&empty));

        let mut missing_pubkey = tauri::Config::default();
        missing_pubkey.plugins.0.insert(
            "updater".to_string(),
            serde_json::json!({
                "pubkey": "   ",
                "endpoints": ["https://downloads.easydatabase.app/releases/updater-latest.json"]
            }),
        );
        assert!(!has_updater_config(&missing_pubkey));

        let mut empty_endpoints = tauri::Config::default();
        empty_endpoints.plugins.0.insert(
            "updater".to_string(),
            serde_json::json!({
                "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk=",
                "endpoints": []
            }),
        );
        assert!(!has_updater_config(&empty_endpoints));

        let mut valid = tauri::Config::default();
        valid.plugins.0.insert(
            "updater".to_string(),
            serde_json::json!({
                "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk=",
                "endpoints": ["https://downloads.easydatabase.app/releases/updater-latest.json"]
            }),
        );
        assert!(has_updater_config(&valid));
    }
}
