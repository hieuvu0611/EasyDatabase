use super::*;

#[test]
fn unrelated_settings_load_without_reading_ai_keychain() {
    let dir = std::env::temp_dir().join(format!("ed-settings-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("settings.json");
    fs::write(&path, r#"{"mcp_read_only":true,"backup":{"s3":{"region":"test","bucket":"example"}},"ai":{"openai_api_key":"KEYCHAIN_STORED"}}"#).unwrap();
    let settings = load_settings_unresolved_from(&path).unwrap();
    assert!(settings.mcp_read_only);
    assert_eq!(settings.backup.s3.unwrap().bucket, "example");
    assert_eq!(settings.ai.openai_api_key, "KEYCHAIN_STORED");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn legacy_mcp_access_is_derived_without_rewriting_the_file() {
    use crate::mcp::access::{AccessMode, Capability};
    let dir = std::env::temp_dir().join(format!("ed-settings-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("settings.json");
    let original = r#"{"mcp_read_only":false,"mcp_allow_mutation":true,"mcp_allow_raw_execute":true,"mcp_allow_connection_management":false}"#;
    fs::write(&path, original).unwrap();
    let settings = load_settings_unresolved_from(&path).unwrap();
    assert!(settings.mcp_access_migration_notice);
    let access = settings.mcp_access.unwrap();
    assert_eq!(
        access.resolve(Capability::InsertData, None, None).0,
        AccessMode::Manual
    );
    assert_eq!(
        access.resolve(Capability::RawWrite, None, None).0,
        AccessMode::Manual
    );
    assert_eq!(
        access.resolve(Capability::Connect, None, None).0,
        AccessMode::Disabled
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn invalid_mcp_access_configuration_is_not_silently_reset() {
    let dir = std::env::temp_dir().join(format!("ed-settings-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("settings.json");
    fs::write(
        &path,
        r#"{"mcp_access":{"version":2,"global":{},"groups":{},"connections":{}}}"#,
    )
    .unwrap();
    assert!(load_settings_unresolved_from(&path).is_err());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn selected_ai_key_does_not_read_unrelated_credentials() {
    let mut settings: Settings = serde_json::from_value(serde_json::json!({
        "mcp_read_only": true,
        "backup": {"s3": {"region": "test", "bucket": "example"}},
        "ai": {"openai_api_key": "KEYCHAIN_STORED", "claude_api_key": "KEYCHAIN_STORED"}
    }))
    .unwrap();
    assert!(settings.mcp_read_only);
    assert!(settings.backup.s3.is_some());
    resolve_selected_ai_secret_with(&mut settings, "", "openai", &|account| {
        if account == "openai_api_key" {
            Ok("openai-secret".into())
        } else {
            Err(AppError::new("unrelated key unavailable"))
        }
    })
    .unwrap();
    assert_eq!(settings.ai.openai_api_key, "openai-secret");
    assert_eq!(settings.ai.claude_api_key, "KEYCHAIN_STORED");
    assert!(
        resolve_selected_ai_secret_with(&mut settings, "", "claude-api", &|_| Err(AppError::new(
            "key unavailable"
        )))
        .is_err()
    );
}

#[test]
fn synthesized_legacy_profile_can_keep_using_the_legacy_key() {
    let mut stored = Settings::default();
    stored.ai.openai_api_key = "KEYCHAIN_STORED".into();
    let mut ai = stored.ai.clone();
    synthesize_legacy_models(&mut ai);
    let profile = ai.models.iter().find(|p| p.id == "legacy-openai").unwrap();
    assert!(uses_synthesized_legacy_key(profile, &stored));
    assert_eq!(
        store_ai_secret_with(
            "KEYCHAIN_STORED",
            "KEYCHAIN_STORED",
            "KEYCHAIN_STORED",
            &|_| Err(AppError::new("unavailable"))
        )
        .unwrap(),
        "KEYCHAIN_STORED"
    );
}

#[test]
fn detects_legacy_ai_credentials_but_not_keychain_references() {
    let legacy = serde_json::json!({"ai": {"models": [{"api_key": "HEX:616263"}]}});
    assert!(has_legacy_ai_secret(&legacy));
    let secure = serde_json::json!({"ai": {"models": [{"api_key": "KEYCHAIN_REF:00000000-0000-0000-0000-000000000001"}]}});
    assert!(!has_legacy_ai_secret(&secure));
}

#[test]
fn ai_storage_keeps_existing_reference_and_reports_keychain_failures() {
    let reference = "KEYCHAIN_REF:00000000-0000-0000-0000-000000000001";
    let unavailable = |_: &str| Err(AppError::new("keychain unavailable"));
    assert_eq!(
        store_ai_secret_with("KEYCHAIN_STORED", "secret", reference, &unavailable).unwrap(),
        reference
    );
    assert!(store_ai_secret_with("new secret", "old secret", reference, &unavailable).is_err());
    assert!(store_ai_secret_with(
        "KEYCHAIN_STORED",
        "old secret",
        "HEX:6f6c6420736563726574",
        &unavailable
    )
    .is_err());
}

#[test]
fn secret_resolution_preserves_reference_when_keychain_read_fails() {
    let mut secret = "KEYCHAIN_STORED".to_string();
    let result = resolve_stored_secret_with(&mut secret, "account", |_| {
        Err(AppError::new("keychain unavailable"))
    });
    assert!(result.is_err());
    assert_eq!(secret, "KEYCHAIN_STORED");
}

#[test]
fn secret_resolution_reports_invalid_legacy_encoding() {
    for value in ["HEX:zz", "HEX:é"] {
        let mut secret = value.to_string();
        assert!(resolve_stored_secret_with(&mut secret, "account", |_| unreachable!()).is_err());
        assert_eq!(secret, value);
    }
}

#[test]
fn test_settings_serialization() {
    let default_settings = Settings::default();
    assert_eq!(default_settings.language, "en");
    assert_eq!(default_settings.editor.tab_size, 4);

    let json = serde_json::to_string(&default_settings).unwrap();
    let deserialized: Settings = serde_json::from_str(&json).unwrap();
    assert_eq!(deserialized.language, "en");
    assert_eq!(deserialized.editor.tab_size, 4);

    let custom_json = r#"{"language": "vi", "editor": {"tab_size": 2}, "mcp_port": 5000}"#;
    let deserialized_custom: Settings = serde_json::from_str(custom_json).unwrap();
    assert_eq!(deserialized_custom.language, "vi");
    assert_eq!(deserialized_custom.editor.tab_size, 2);
    assert_eq!(deserialized_custom.mcp_port, 5000);
    assert_eq!(deserialized_custom.ai.backend, "openai"); // should fallback to default
}

#[test]
fn old_backup_config_without_s3_still_parses() {
    let s: Settings = serde_json::from_str(r#"{"backup": {"default_dir": "/b"}}"#).unwrap();
    assert_eq!(s.backup.default_dir.as_deref(), Some("/b"));
    assert!(s.backup.s3.is_none());
}

#[test]
fn s3_config_defaults_to_machine_credentials() {
    let s: Settings =
        serde_json::from_str(r#"{"backup": {"s3": {"region": "ap-southeast-1", "bucket": "b"}}}"#)
            .unwrap();
    let s3 = s.backup.s3.unwrap();
    assert_eq!(s3.auth_mode, S3AuthMode::Default);
    assert_eq!((s3.profile.as_str(), s3.access_key_id.as_str()), ("", ""));
}

#[test]
fn ai_model_profile_redacts_api_key_in_debug() {
    let profile = AiModelProfile {
        id: "openai-gpt-4o".to_string(),
        name: "GPT-4o".to_string(),
        provider: "openai".to_string(),
        model: "gpt-4o".to_string(),
        api_key: "sk-super-secret-12345".to_string(),
        base_url: "https://api.openai.com/v1".to_string(),
        enabled: true,
        temperature: Some(0.2),
        max_tokens: Some(4096),
        reasoning_effort: Some("high".to_string()),
        system_prompt_override: Some("Use snake_case".to_string()),
        native_tools: None,
    };
    let dbg = format!("{profile:?}");
    assert!(dbg.contains("<redacted>"));
    assert!(!dbg.contains("sk-super-secret-12345"));
    assert!(dbg.contains("4096"));
}

#[test]
fn ai_model_profile_and_agent_knowledge_item_serialization() {
    let raw_json = r#"{
            "ai": {
                "models": [
                    {
                        "id": "o3-profile",
                        "name": "OpenAI o3",
                        "provider": "openai",
                        "model": "o3",
                        "temperature": 0.1,
                        "max_tokens": 8192,
                        "reasoning_effort": "high",
                        "system_prompt_override": "Think deeply."
                    }
                ],
                "rules": [
                    {
                        "id": "rule-1",
                        "name": "Snake Case Rule",
                        "content": "Always use snake_case."
                    }
                ]
            }
        }"#;
    let parsed: Settings = serde_json::from_str(raw_json).unwrap();
    assert_eq!(parsed.ai.models.len(), 1);
    let m = &parsed.ai.models[0];
    assert_eq!(m.id, "o3-profile");
    assert_eq!(m.temperature, Some(0.1));
    assert_eq!(m.max_tokens, Some(8192));
    assert_eq!(m.reasoning_effort.as_deref(), Some("high"));
    assert_eq!(m.system_prompt_override.as_deref(), Some("Think deeply."));

    assert_eq!(parsed.ai.rules.len(), 1);
    let r = &parsed.ai.rules[0];
    assert_eq!(r.id, "rule-1");
    assert_eq!(r.kind, "rule");
    assert_eq!(r.scope, "always");
    assert!(r.enabled);
    assert_eq!(r.content, "Always use snake_case.");
}

#[test]
fn synthesize_legacy_models_migrates_existing_keys() {
    let mut ai = AiConfig {
        backend: "claude-api".to_string(),
        claude_api_key: "sk-ant-legacy".to_string(),
        openai_api_key: "sk-openai-legacy".to_string(),
        openai_model: "deepseek-chat".to_string(),
        openai_base_url: "https://api.deepseek.com/v1".to_string(),
        ..AiConfig::default()
    };
    synthesize_legacy_models(&mut ai);
    assert_eq!(ai.models.len(), 2);
    assert_eq!(ai.default_model_id.as_deref(), Some("legacy-claude"));
    assert_eq!(ai.agent_model_id.as_deref(), Some("legacy-claude"));
}

#[test]
fn auto_check_updates_defaults_true_and_preserves_false() {
    let legacy: Settings = serde_json::from_str("{}").unwrap();
    assert!(legacy.auto_check_updates);

    let disabled: Settings = serde_json::from_str(r#"{"auto_check_updates": false}"#).unwrap();
    assert!(!disabled.auto_check_updates);
}
