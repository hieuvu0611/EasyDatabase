use std::fs;
use std::path::PathBuf;

use crate::error::AppError;

fn settings_path() -> Result<PathBuf, AppError> {
    #[cfg(test)]
    if let Some(dir) = std::env::var_os("TOOLSQL_TEST_CONFIG_DIR") {
        let dir = PathBuf::from(dir);
        fs::create_dir_all(&dir).map_err(|e| AppError::new(e.to_string()))?;
        return Ok(dir.join("settings.json"));
    }
    let dir = dirs::config_dir()
        .ok_or_else(|| AppError::new("Cannot determine config directory"))?
        .join("easydatabase");
    fs::create_dir_all(&dir).map_err(|e| AppError::new(e.to_string()))?;
    Ok(dir.join("settings.json"))
}

#[path = "settings_types.rs"]
pub mod settings_types;
pub use self::settings_types::*;

fn hex_decode(s: &str) -> Option<String> {
    if s.len() % 2 != 0 || !s.is_ascii() {
        return None;
    }
    let mut bytes = Vec::new();
    for i in (0..s.len()).step_by(2) {
        let hex = &s[i..i + 2];
        let byte = u8::from_str_radix(hex, 16).ok()?;
        bytes.push(byte);
    }
    String::from_utf8(bytes).ok()
}

fn resolve_stored_secret_with(
    secret: &mut String,
    account: &str,
    read: impl FnOnce(&str) -> Result<String, AppError>,
) -> Result<(), AppError> {
    if let Some(hex) = secret.strip_prefix("HEX:") {
        *secret =
            hex_decode(hex).ok_or_else(|| AppError::new("Cannot decode stored AI credential"))?;
    } else if crate::credentials::is_reference(secret) {
        *secret = crate::credentials::read(secret)?;
    } else if *secret == "KEYCHAIN_STORED" {
        *secret = read(account)?;
    }
    Ok(())
}

fn resolve_stored_secret(secret: &mut String, account: &str) -> Result<(), AppError> {
    resolve_stored_secret_with(secret, account, |account| {
        keyring::Entry::new("easydatabase", account)
            .and_then(|entry| entry.get_password())
            .map_err(|_| AppError::new("Cannot read an AI credential from the system keychain"))
    })
}

fn synthesize_legacy_models(ai: &mut AiConfig) {
    if !ai.models.is_empty() {
        return;
    }

    let mut synthesized = Vec::new();

    if !ai.openai_api_key.trim().is_empty() {
        let model = if ai.openai_model.trim().is_empty() {
            default_openai_model()
        } else {
            ai.openai_model.trim().to_string()
        };
        let base_url = if ai.openai_base_url.trim().is_empty() {
            default_openai_base_url()
        } else {
            ai.openai_base_url.trim().to_string()
        };
        synthesized.push(AiModelProfile {
            id: "legacy-openai".to_string(),
            name: format!("OpenAI ({model})"),
            provider: "openai".to_string(),
            model,
            api_key: ai.openai_api_key.clone(),
            base_url,
            enabled: true,
            temperature: None,
            max_tokens: None,
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        });
    }

    if !ai.claude_api_key.trim().is_empty() {
        synthesized.push(AiModelProfile {
            id: "legacy-claude".to_string(),
            name: "Claude Sonnet 4.5".to_string(),
            provider: "claude-api".to_string(),
            model: "claude-sonnet-4-5".to_string(),
            api_key: ai.claude_api_key.clone(),
            base_url: "https://api.anthropic.com".to_string(),
            enabled: true,
            temperature: None,
            max_tokens: None,
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        });
    }

    if ai.backend == "ollama" {
        let model = if ai.ollama_model.trim().is_empty() {
            default_ollama_model()
        } else {
            ai.ollama_model.trim().to_string()
        };
        let base_url = if ai.ollama_url.trim().is_empty() {
            default_ollama_url()
        } else {
            ai.ollama_url.trim().to_string()
        };
        synthesized.push(AiModelProfile {
            id: "legacy-ollama".to_string(),
            name: format!("Ollama ({model})"),
            provider: "ollama".to_string(),
            model,
            api_key: String::new(),
            base_url,
            enabled: true,
            temperature: None,
            max_tokens: None,
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        });
    }

    if !synthesized.is_empty() {
        if ai.default_model_id.is_none() {
            let matching_id = synthesized
                .iter()
                .find(|m| m.provider == ai.backend)
                .or_else(|| synthesized.first())
                .map(|m| m.id.clone());
            ai.default_model_id.clone_from(&matching_id);
            if ai.agent_model_id.is_none() {
                ai.agent_model_id = matching_id;
            }
        }
        ai.models = synthesized;
    }
}

fn load_settings_unresolved_sync() -> Result<Settings, AppError> {
    let path = settings_path()?;
    load_settings_unresolved_from(&path)
}

fn load_settings_unresolved_from(path: &std::path::Path) -> Result<Settings, AppError> {
    let settings = if !path.exists() {
        Settings::default()
    } else {
        let raw = fs::read_to_string(path).map_err(|e| AppError::new(e.to_string()))?;
        let parsed: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|e| AppError::new(format!("Cannot parse settings: {e}")))?;
        let mut s: Settings = serde_json::from_value(parsed.clone())
            .map_err(|e| AppError::new(format!("Cannot parse settings: {e}")))?;

        if s.mcp_access.is_none() {
            s.mcp_access = Some(crate::mcp::access::AccessSettings::from_legacy(&s));
            s.mcp_access_migration_notice = true;
        }
        if let Some(access) = &s.mcp_access {
            access.validate().map_err(AppError::new)?;
        }

        // Migrate old flat config keys to nested structures
        if s.ai.claude_api_key.is_empty() {
            if let Some(val) = parsed.get("claude_api_key").and_then(|v| v.as_str()) {
                s.ai.claude_api_key = val.to_string();
            }
        }
        if s.ai.backend == "openai" && parsed.get("ai_backend").is_some() {
            if let Some(val) = parsed.get("ai_backend").and_then(|v| v.as_str()) {
                s.ai.backend = val.to_string();
            }
        }
        if s.ai.openai_api_key.is_empty() {
            if let Some(val) = parsed.get("openai_api_key").and_then(|v| v.as_str()) {
                s.ai.openai_api_key = val.to_string();
            }
        }
        if s.ai.openai_base_url == default_openai_base_url() {
            if let Some(val) = parsed.get("openai_base_url").and_then(|v| v.as_str()) {
                s.ai.openai_base_url = val.to_string();
            }
        }
        if s.ai.openai_model == default_openai_model() {
            if let Some(val) = parsed.get("openai_model").and_then(|v| v.as_str()) {
                s.ai.openai_model = val.to_string();
            }
        }
        if s.ai.ollama_model == default_ollama_model() {
            if let Some(val) = parsed.get("ollama_model").and_then(|v| v.as_str()) {
                s.ai.ollama_model = val.to_string();
            }
        }
        if s.ai.ollama_url == default_ollama_url() {
            if let Some(val) = parsed.get("ollama_url").and_then(|v| v.as_str()) {
                s.ai.ollama_url = val.to_string();
            }
        }
        if !s.security.use_keyring && parsed.get("use_keyring").is_some() {
            if let Some(val) = parsed.get("use_keyring").and_then(|v| v.as_bool()) {
                s.security.use_keyring = val;
            }
        }

        s
    };

    Ok(settings)
}

fn load_settings_sync() -> Result<Settings, AppError> {
    let mut settings = load_settings_unresolved_sync()?;
    resolve_stored_secret(&mut settings.ai.claude_api_key, "claude_api_key")?;
    resolve_stored_secret(&mut settings.ai.openai_api_key, "openai_api_key")?;

    for profile in &mut settings.ai.models {
        let account = format!("ai_model_key_{}", profile.id);
        resolve_stored_secret(&mut profile.api_key, &account)?;
    }

    if settings.ai.models.is_empty() {
        synthesize_legacy_models(&mut settings.ai);
    }

    Ok(settings)
}

pub async fn load_settings_internal() -> Result<Settings, AppError> {
    let mut settings = load_settings_unresolved_sync()?;
    if settings.ai.models.is_empty() {
        synthesize_legacy_models(&mut settings.ai);
    }
    Ok(settings)
}

fn resolve_selected_ai_secret(
    settings: &mut Settings,
    profile_id: &str,
    provider: &str,
) -> Result<(), AppError> {
    resolve_selected_ai_secret_with(settings, profile_id, provider, &|account| {
        keyring::Entry::new("easydatabase", account)
            .and_then(|entry| entry.get_password())
            .map_err(|_| AppError::new("Cannot read an AI credential from the system keychain"))
    })
}

fn resolve_selected_ai_secret_with(
    settings: &mut Settings,
    profile_id: &str,
    provider: &str,
    read: &impl Fn(&str) -> Result<String, AppError>,
) -> Result<(), AppError> {
    if let Some(profile) = settings.ai.models.iter_mut().find(|p| p.id == profile_id) {
        if !profile.api_key.trim().is_empty() {
            return resolve_stored_secret_with(
                &mut profile.api_key,
                &format!("ai_model_key_{}", profile.id),
                read,
            );
        }
    }
    match provider {
        "openai" => {
            resolve_stored_secret_with(&mut settings.ai.openai_api_key, "openai_api_key", read)
        }
        "claude-api" => {
            resolve_stored_secret_with(&mut settings.ai.claude_api_key, "claude_api_key", read)
        }
        _ => Ok(()),
    }
}

pub async fn load_ai_settings(model_id: Option<&str>, agent: bool) -> Result<Settings, AppError> {
    let _guard = crate::credentials::lock_config()?;
    let mut settings = load_settings_unresolved_sync()?;
    let chosen = model_id.or({
        if agent {
            settings.ai.agent_model_id.as_deref()
        } else {
            None
        }
    });
    let target = crate::commands::ai::resolve_ai_target(&settings, chosen);
    if target.provider != "ollama" && !target.api_key.is_empty() {
        resolve_selected_ai_secret(&mut settings, &target.profile_id, &target.provider)?;
    }
    Ok(settings)
}

pub async fn load_ai_provider_settings(
    profile_id: Option<&str>,
    provider: &str,
) -> Result<Settings, AppError> {
    let _guard = crate::credentials::lock_config()?;
    let mut settings = load_settings_unresolved_sync()?;
    resolve_selected_ai_secret(&mut settings, profile_id.unwrap_or(""), provider)?;
    Ok(settings)
}

fn store_ai_secret_with(
    value: &str,
    existing: &str,
    stored: &str,
    store: &impl Fn(&str) -> Result<String, AppError>,
) -> Result<String, AppError> {
    if value == "KEYCHAIN_STORED" {
        if stored == "KEYCHAIN_STORED" || crate::credentials::is_reference(stored) {
            return Ok(stored.to_string());
        }
        if existing.is_empty()
            || existing == "KEYCHAIN_STORED"
            || crate::credentials::is_reference(existing)
        {
            return Err(AppError::new("Saved AI credential was not found"));
        }
        let mut legacy = existing.to_string();
        resolve_stored_secret_with(&mut legacy, "", |_| {
            Err(AppError::new("Saved AI credential was not found"))
        })?;
        return store(&legacy);
    }
    if value == existing
        && (stored == "KEYCHAIN_STORED" || crate::credentials::is_reference(stored))
    {
        Ok(stored.to_string())
    } else if value.is_empty() {
        Ok(String::new())
    } else {
        store(value)
    }
}

fn mask_ai_secrets(settings: &mut Settings) {
    for secret in [
        &mut settings.ai.claude_api_key,
        &mut settings.ai.openai_api_key,
    ] {
        if !secret.is_empty() {
            *secret = "KEYCHAIN_STORED".to_string();
        }
    }
    for profile in &mut settings.ai.models {
        if !profile.api_key.is_empty() {
            profile.api_key = "KEYCHAIN_STORED".to_string();
        }
    }
}

fn ai_references(settings: &Settings) -> Vec<String> {
    let mut values = vec![
        settings.ai.claude_api_key.clone(),
        settings.ai.openai_api_key.clone(),
    ];
    values.extend(settings.ai.models.iter().map(|model| model.api_key.clone()));
    values
}

fn uses_synthesized_legacy_key(profile: &AiModelProfile, stored: &Settings) -> bool {
    if profile.api_key != "KEYCHAIN_STORED"
        || stored.ai.models.iter().any(|item| item.id == profile.id)
    {
        return false;
    }
    match (profile.id.as_str(), profile.provider.as_str()) {
        ("legacy-openai", "openai") => !stored.ai.openai_api_key.is_empty(),
        ("legacy-claude", "claude-api") => !stored.ai.claude_api_key.is_empty(),
        _ => false,
    }
}

fn remove_old_legacy_ai(stored: &Settings, current: &Settings) -> Result<(), AppError> {
    for (old, new, account) in [
        (
            &stored.ai.claude_api_key,
            &current.ai.claude_api_key,
            "claude_api_key",
        ),
        (
            &stored.ai.openai_api_key,
            &current.ai.openai_api_key,
            "openai_api_key",
        ),
    ] {
        if old == "KEYCHAIN_STORED" && new != "KEYCHAIN_STORED" {
            crate::credentials::delete_legacy(account)?;
        }
    }
    for old in &stored.ai.models {
        if old.api_key == "KEYCHAIN_STORED"
            && current
                .ai
                .models
                .iter()
                .find(|model| model.id == old.id)
                .is_none_or(|model| model.api_key != "KEYCHAIN_STORED")
        {
            crate::credentials::delete_legacy(&format!("ai_model_key_{}", old.id))?;
        }
    }
    Ok(())
}

fn has_legacy_ai_secret(raw: &serde_json::Value) -> bool {
    fn unprotected(value: Option<&serde_json::Value>) -> bool {
        value.and_then(serde_json::Value::as_str).is_some_and(|s| {
            !s.is_empty() && s != "KEYCHAIN_STORED" && !crate::credentials::is_reference(s)
        })
    }
    let ai = raw.get("ai");
    ["claude_api_key", "openai_api_key"]
        .iter()
        .any(|key| unprotected(raw.get(key)) || unprotected(ai.and_then(|v| v.get(key))))
        || ai
            .and_then(|v| v.get("models"))
            .and_then(serde_json::Value::as_array)
            .is_some_and(|models| models.iter().any(|model| unprotected(model.get("api_key"))))
}

#[tauri::command]
pub async fn load_settings() -> Result<Settings, AppError> {
    let _guard = crate::credentials::lock_config()?;
    let mut settings = load_settings_unresolved_sync()?;
    let path = settings_path()?;
    if path.exists() {
        let raw = fs::read_to_string(&path).map_err(|e| AppError::new(e.to_string()))?;
        let value: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|e| AppError::new(format!("Cannot parse settings: {e}")))?;
        if has_legacy_ai_secret(&value) {
            return save_settings_locked(load_settings_sync()?);
        }
    }
    if settings.ai.models.is_empty() {
        synthesize_legacy_models(&mut settings.ai);
    }
    mask_ai_secrets(&mut settings);
    Ok(settings)
}

#[tauri::command]
pub async fn save_settings(settings: Settings) -> Result<Settings, AppError> {
    let _guard = crate::credentials::lock_config()?;
    save_settings_locked(settings)
}

fn save_settings_locked(mut settings: Settings) -> Result<Settings, AppError> {
    if let Some(access) = &settings.mcp_access {
        access.validate().map_err(AppError::new)?;
    }
    let path = settings_path()?;
    let mut existing = load_settings_unresolved_sync()?;
    // Older frontends do not send this field; retaining it prevents an unrelated
    // settings save from silently replacing configured access permissions.
    if settings.mcp_access.is_none() {
        settings.mcp_access.clone_from(&existing.mcp_access);
        settings.mcp_access_migration_notice = existing.mcp_access_migration_notice;
    }
    if existing.ai.models.is_empty() {
        synthesize_legacy_models(&mut existing.ai);
    }
    let stored = load_settings_unresolved_from(&path)?;

    // Sync legacy fields from default_model_id profile if legacy fields are empty
    if let Some(ref def_id) = settings.ai.default_model_id {
        if let Some(def_profile) = settings.ai.models.iter().find(|m| &m.id == def_id) {
            let resolved_def_key = if def_profile.api_key == "KEYCHAIN_STORED" {
                String::new()
            } else {
                def_profile.api_key.clone()
            };
            settings.ai.backend = def_profile.provider.clone();
            match def_profile.provider.as_str() {
                "openai" => {
                    if settings.ai.openai_api_key.is_empty() && !resolved_def_key.is_empty() {
                        settings.ai.openai_api_key = resolved_def_key;
                    }
                    if !def_profile.base_url.trim().is_empty() {
                        settings.ai.openai_base_url = def_profile.base_url.clone();
                    }
                    if !def_profile.model.trim().is_empty() {
                        settings.ai.openai_model = def_profile.model.clone();
                    }
                }
                "claude-api" => {
                    if settings.ai.claude_api_key.is_empty() && !resolved_def_key.is_empty() {
                        settings.ai.claude_api_key = resolved_def_key;
                    }
                }
                "ollama" => {
                    if !def_profile.base_url.trim().is_empty() {
                        settings.ai.ollama_url = def_profile.base_url.clone();
                    }
                    if !def_profile.model.trim().is_empty() {
                        settings.ai.ollama_model = def_profile.model.clone();
                    }
                }
                _ => {}
            }
        }
    }

    // New entries never overwrite existing keychain entries before the file is replaced.
    let staged = crate::credentials::StagedCredentials::new();
    let store = |value: &str| staged.store(value);
    settings.ai.claude_api_key = store_ai_secret_with(
        &settings.ai.claude_api_key,
        &existing.ai.claude_api_key,
        &stored.ai.claude_api_key,
        &store,
    )?;
    settings.ai.openai_api_key = store_ai_secret_with(
        &settings.ai.openai_api_key,
        &existing.ai.openai_api_key,
        &stored.ai.openai_api_key,
        &store,
    )?;
    for profile in &mut settings.ai.models {
        if uses_synthesized_legacy_key(profile, &stored) {
            profile.api_key.clear();
            continue;
        }
        let old = existing
            .ai
            .models
            .iter()
            .find(|item| item.id == profile.id)
            .map(|item| item.api_key.as_str())
            .unwrap_or("");
        let old_stored = stored
            .ai
            .models
            .iter()
            .find(|item| item.id == profile.id)
            .map(|item| item.api_key.as_str())
            .unwrap_or("");
        profile.api_key = store_ai_secret_with(&profile.api_key, old, old_stored, &store)?;
    }
    settings.security.use_keyring = true;
    let json = serde_json::to_string_pretty(&settings).map_err(|e| AppError::new(e.to_string()))?;
    crate::credentials::write_config(&path, &json)?;
    staged.commit();
    crate::credentials::delete_obsolete(&ai_references(&stored), &ai_references(&settings))?;
    remove_old_legacy_ai(&stored, &settings)?;
    mask_ai_secrets(&mut settings);
    Ok(settings)
}

/// Write text content to a path chosen by the user via the native save dialog.
#[tauri::command]
pub async fn save_to_file(path: String, content: String) -> Result<(), AppError> {
    let validated = crate::backup_file::validate_user_output_path(&path)?;
    tokio::task::spawn_blocking(move || {
        fs::write(&validated, content).map_err(|e| AppError::new(e.to_string()))
    })
    .await
    .map_err(|e| AppError::new(e.to_string()))?
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
#[path = "settings_tests.rs"]
mod tests;
