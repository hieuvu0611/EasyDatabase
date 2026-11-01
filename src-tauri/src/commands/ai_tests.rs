use super::*;

#[tokio::test]
async fn agent_stop_drops_active_request_and_cleans_registration() {
    struct DropNotify(Option<tokio::sync::oneshot::Sender<()>>);
    impl Drop for DropNotify {
        fn drop(&mut self) {
            if let Some(sender) = self.0.take() {
                sender.send(()).unwrap();
            }
        }
    }
    let registry = crate::query_cancellation::QueryCancellations::default();
    let (guard, cancel, _) = registry.register("model-1").unwrap();
    let (started, ready) = tokio::sync::oneshot::channel();
    let (dropped, observed) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        let _guard = guard;
        cancel_agent_request(cancel, async move {
            let _notify = DropNotify(Some(dropped));
            started.send(()).unwrap();
            std::future::pending::<Result<(), AppError>>().await
        })
        .await
    });
    ready.await.unwrap();
    assert!(registry.cancel("model-1"));
    assert!(task.await.unwrap().is_err());
    observed.await.unwrap();
    assert!(!registry.cancel("model-1"));
}

#[tokio::test]
async fn agent_stop_closes_inflight_http_request() {
    use tokio::io::AsyncReadExt;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (received, ready) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buffer = [0; 4096];
        assert!(socket.read(&mut buffer).await.unwrap() > 0);
        received.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(5), socket.read(&mut buffer))
            .await
            .unwrap()
            .unwrap()
    });
    let registry = crate::query_cancellation::QueryCancellations::default();
    let (guard, cancel, _) = registry.register("http-request").unwrap();
    let request = tokio::spawn(async move {
        let _guard = guard;
        cancel_agent_request(cancel, async move {
            reqwest::Client::new()
                .get(format!("http://{address}/"))
                .send()
                .await
                .map_err(|error| AppError::new(error.to_string()))?;
            Ok(())
        })
        .await
    });
    ready.await.unwrap();
    assert!(registry.cancel("http-request"));
    assert!(request.await.unwrap().is_err());
    assert_eq!(server.await.unwrap(), 0);
    assert!(!registry.cancel("http-request"));
}

#[tokio::test]
async fn agent_stop_before_poll_wins_over_ready_response() {
    let registry = crate::query_cancellation::QueryCancellations::default();
    let (_guard, cancel, _) = registry.register("model-2").unwrap();
    assert!(registry.cancel("model-2"));
    assert!(
        cancel_agent_request(cancel, async { Ok::<_, AppError>(42) })
            .await
            .is_err()
    );
}

#[tokio::test]
async fn agent_response_and_errors_propagate_without_stop() {
    let registry = crate::query_cancellation::QueryCancellations::default();
    let (_guard, cancel, _) = registry.register("model-3").unwrap();
    assert_eq!(
        cancel_agent_request(cancel, async { Ok::<_, AppError>(42) })
            .await
            .unwrap(),
        42
    );
    let (_guard2, cancel2, _) = registry.register("model-4").unwrap();
    let error = cancel_agent_request(cancel2, async {
        Err::<(), _>(AppError::new("provider failed"))
    })
    .await
    .unwrap_err();
    assert!(error.to_string().contains("provider failed"));
}

#[test]
fn ai_client_is_built_once_and_shared() {
    let first = ai_client().expect("client");
    let second = ai_client().expect("client");
    assert!(std::ptr::eq(first, second));
}

#[test]
fn strip_markdown_fences_handles_all_dialects() {
    assert_eq!(
        strip_markdown_fences("```postgresql\nSELECT * FROM \"users\";\n```"),
        "SELECT * FROM \"users\";"
    );
    assert_eq!(strip_markdown_fences("```sql\nSELECT 1;\n```"), "SELECT 1;");
    assert_eq!(
        strip_markdown_fences("```json\n[{\"column\": \"id\"}]\n```"),
        "[{\"column\": \"id\"}]"
    );
    assert_eq!(strip_markdown_fences("SELECT 1;"), "SELECT 1;");
}

#[test]
fn split_think_and_extract_layout_json_handles_braces_in_think() {
    let raw = "<think>First let's check {users, roles} and {orders} in the schema.</think>\n\
                   Here is the organized layout:\n\
                   ```json\n\
                   {\n\
                     \"thinking\": [\"Users is the root table\"],\n\
                     \"recommended_layout_mode\": \"radial\",\n\
                     \"recommended_view_mode\": \"keys\",\n\
                     \"recommended_edge_style\": \"bezier\",\n\
                     \"domains\": [\n\
                       {\"name\": \"Identity\", \"color\": \"#3b82f6\", \"tables\": [\"users\", \"roles\"]}\n\
                     ]\n\
                   }\n\
                   ```";
    let (think, without_think) = split_think_blocks(raw);
    assert_eq!(
        think.as_deref(),
        Some("First let's check {users, roles} and {orders} in the schema.")
    );
    let val = extract_layout_json_value(&without_think).expect("valid layout json");
    assert_eq!(val["domains"][0]["name"], "Identity");
    assert_eq!(val["recommended_layout_mode"], "radial");
    assert_eq!(val["recommended_view_mode"], "keys");
    assert_eq!(val["recommended_edge_style"], "bezier");
}

#[test]
fn build_er_layout_prompts_handles_default_and_custom_prompts_in_both_languages() {
    let schema = r#"[{"name":"users"},{"name":"orders"}]"#;

    let (sys_en, user_en) = build_er_layout_prompts("en", schema, None);
    assert!(sys_en.contains("concise English"));
    assert!(sys_en.contains("\"recommended_layout_mode\""));
    assert!(!sys_en.contains("CRITICAL USER INSTRUCTION"));
    assert!(!user_en.contains("User custom layout instruction"));
    assert!(user_en.contains(schema));

    let (sys_empty, user_empty) = build_er_layout_prompts("en", schema, Some("   "));
    assert!(!sys_empty.contains("CRITICAL USER INSTRUCTION"));
    assert!(!user_empty.contains("User custom layout instruction"));

    let custom = "  Group into 3 microservices: Auth, Billing, Inventory and use radial mode  ";
    let (sys_vi, user_vi) = build_er_layout_prompts("vi", schema, Some(custom));
    assert!(sys_vi.contains("Tiếng Việt"));
    assert!(sys_vi.contains("6. CRITICAL USER INSTRUCTION"));
    assert!(user_vi
        .contains("Group into 3 microservices: Auth, Billing, Inventory and use radial mode"));
    assert!(user_vi.contains("User custom layout instruction:"));
    assert!(user_vi.contains(schema));
}

#[test]
fn effective_system_prompt_respects_override() {
    let mut settings = Settings::default();
    assert_eq!(effective_system_prompt(&settings, "Base"), "Base");
    settings.ai.system_prompt_override = Some("Use lowercase keywords.".to_string());
    assert_eq!(
        effective_system_prompt(&settings, "Base"),
        "Base\n\nAdditional instructions:\nUse lowercase keywords."
    );
}

#[test]
fn resolve_ai_target_prioritizes_override_then_default_then_legacy() {
    let mut settings = Settings::default();
    settings.ai.openai_api_key = "sk-legacy-openai".to_string();
    settings.ai.models = vec![
        AiModelProfile {
            id: "deepseek-v3".to_string(),
            name: "DeepSeek V3".to_string(),
            provider: "openai".to_string(),
            model: "deepseek-chat".to_string(),
            api_key: "sk-deepseek-123".to_string(),
            base_url: "https://api.deepseek.com/v1".to_string(),
            enabled: true,
            temperature: Some(0.3),
            max_tokens: Some(4096),
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        },
        AiModelProfile {
            id: "claude-sonnet".to_string(),
            name: "Claude Sonnet 4.5".to_string(),
            provider: "claude-api".to_string(),
            model: "claude-sonnet-4-5".to_string(),
            api_key: "sk-ant-456".to_string(),
            base_url: "https://api.anthropic.com".to_string(),
            enabled: true,
            temperature: None,
            max_tokens: Some(8192),
            reasoning_effort: None,
            system_prompt_override: Some("Be concise".to_string()),
            native_tools: None,
        },
    ];
    settings.ai.default_model_id = Some("deepseek-v3".to_string());

    // 1. Default model resolution
    let def_target = resolve_ai_target(&settings, None);
    assert_eq!(def_target.profile_id, "deepseek-v3");
    assert_eq!(def_target.model, "deepseek-chat");
    assert_eq!(def_target.api_key, "sk-deepseek-123");
    assert_eq!(def_target.temperature, Some(0.3));
    assert_eq!(def_target.max_tokens, Some(4096));

    // 2. Explicit model_id override resolution
    let override_target = resolve_ai_target(&settings, Some("claude-sonnet"));
    assert_eq!(override_target.profile_id, "claude-sonnet");
    assert_eq!(override_target.provider, "claude-api");
    assert_eq!(override_target.api_key, "sk-ant-456");
    assert_eq!(
        override_target.system_prompt_override.as_deref(),
        Some("Be concise")
    );

    // 3. Debug redacts api_key
    let dbg = format!("{override_target:?}");
    assert!(dbg.contains("<redacted>"));
    assert!(!dbg.contains("sk-ant-456"));
}

#[test]
fn testing_synthesized_legacy_profiles_uses_resolved_provider_key() {
    let mut settings = Settings::default();
    settings.ai.openai_api_key = "resolved-openai".into();
    settings.ai.claude_api_key = "resolved-claude".into();
    for (id, provider, expected) in [
        ("legacy-openai", "openai", "resolved-openai"),
        ("legacy-claude", "claude-api", "resolved-claude"),
    ] {
        let profile: AiModelProfile = serde_json::from_value(json!({
            "id": id, "name": "Legacy", "provider": provider,
            "model": "example", "api_key": "KEYCHAIN_STORED"
        }))
        .expect("legacy profile");
        assert_eq!(
            target_for_profile_test(&settings, profile).api_key,
            expected
        );
    }
}

#[test]
fn profile_test_respects_explicit_and_profile_keys_and_openai_endpoint_scope() {
    let mut settings = Settings::default();
    settings.ai.openai_api_key = "legacy-key".into();
    let profile: AiModelProfile = serde_json::from_value(json!({
        "id": "custom", "name": "Custom", "provider": "openai",
        "model": "example", "base_url": "https://custom.example/v1",
        "api_key": "KEYCHAIN_STORED"
    }))
    .expect("custom profile");
    assert!(target_for_profile_test(&settings, profile.clone())
        .api_key
        .is_empty());
    let mut persisted = profile.clone();
    persisted.api_key = "profile-key".into();
    settings.ai.models.push(persisted);
    assert_eq!(
        target_for_profile_test(&settings, profile.clone()).api_key,
        "profile-key"
    );
    let mut explicit = profile;
    explicit.api_key = "new-key".into();
    assert_eq!(
        target_for_profile_test(&settings, explicit).api_key,
        "new-key"
    );
}

#[test]
fn extract_tool_calls_parses_xml_and_fenced_blocks() {
    let raw = "Let me inspect the `users` table first.\n\n\
                   <tool_call>\n\
                   {\"name\": \"describe_table\", \"arguments\": {\"table\": \"users\"}}\n\
                   </tool_call>\n\n\
                   And open a console tab:\n\
                   ```tool_call\n\
                   {\"tool\": \"open_sql_console\", \"args\": {\"sql\": \"SELECT * FROM users LIMIT 10;\", \"auto_run\": true}}\n\
                   ```";
    let (calls, cleaned) = extract_tool_calls(raw);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].id, "call_1");
    assert_eq!(calls[0].name, "describe_table");
    assert_eq!(calls[0].arguments["table"], "users");

    assert_eq!(calls[1].id, "call_2");
    assert_eq!(calls[1].name, "open_sql_console");
    assert_eq!(calls[1].arguments["auto_run"], true);

    assert!(!cleaned.contains("<tool_call>"));
    assert!(!cleaned.contains("```tool_call"));
    assert!(cleaned.contains("Let me inspect the `users` table first."));
}

#[test]
fn build_agent_system_prompt_includes_schema_rules_and_tools_in_agent_modes() {
    let ask_prompt = build_agent_system_prompt(
        Some("postgres"),
        Some("- users (id uuid [PK], email text)"),
        Some("SQL Tab: SELECT * FROM users;"),
        Some("Always answer in Vietnamese"),
        Some("ask"),
        Some("- Rule: Always use explicit column lists"),
        Some("Prefer CTEs over subqueries"),
        false,
    );
    assert!(ask_prompt.contains("PostgreSQL"));
    assert!(ask_prompt.contains("- users (id uuid [PK], email text)"));
    assert!(ask_prompt.contains("SQL Tab: SELECT * FROM users;"));
    assert!(ask_prompt.contains("Always answer in Vietnamese"));
    assert!(ask_prompt.contains("Active Rules, Memories & Skills:"));
    assert!(ask_prompt.contains("Prefer CTEs over subqueries"));
    assert!(!ask_prompt.contains("EasyDatabase Interactive Agent Tool Protocol"));

    let auto_prompt = build_agent_system_prompt(
        Some("postgres"),
        None,
        None,
        None,
        Some("auto-safe"),
        None,
        None,
        false,
    );
    assert!(auto_prompt.contains("EasyDatabase Interactive Agent Tool Protocol"));
    assert!(auto_prompt.contains("run_read_query"));
    assert!(auto_prompt.contains("open_table_tab"));
}

#[test]
fn native_tool_mode_drops_the_xml_protocol_from_the_prompt() {
    let native = build_agent_system_prompt(
        Some("postgres"),
        None,
        None,
        None,
        Some("auto-safe"),
        None,
        None,
        true,
    );
    assert!(native.contains("EasyDatabase Interactive Agent Tools:"));
    assert!(!native.contains("<tool_call>"));
}
