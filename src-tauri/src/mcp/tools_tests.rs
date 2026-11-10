use super::*;
use crate::drivers::Driver;

#[test]
fn approval_preview_redacts_secrets_without_modifying_original_request() {
    let original = json!({"config": {"password":"secret", "connection_string":"postgres://user:secret@host/db", "ssh_tunnel":{"password":"ssh-secret", "key_passphrase":"phrase"}}, "table":"users"});
    let mut preview = original.clone();
    redact_secrets(&mut preview);
    assert_eq!(preview["config"]["password"], "[redacted]");
    assert_eq!(preview["config"]["connection_string"], "[redacted]");
    assert_eq!(preview["config"]["ssh_tunnel"]["password"], "[redacted]");
    assert_eq!(
        preview["config"]["ssh_tunnel"]["key_passphrase"],
        "[redacted]"
    );
    assert_eq!(original["config"]["password"], "secret");
    assert_eq!(preview["table"], "users");
}

#[test]
fn table_listing_json_flags_truncated_lists_only() {
    use crate::model::{TableInfo, TableListing};
    let full = TableListing {
        tables: vec![TableInfo { name: "a".into() }],
        truncated: false,
    };
    assert_eq!(table_listing_json(&full), r#"["a"]"#);
    let partial = TableListing {
        tables: vec![TableInfo { name: "a".into() }],
        truncated: true,
    };
    let value: Value = serde_json::from_str(&table_listing_json(&partial)).unwrap();
    assert_eq!(value["tables"], json!(["a"]));
    assert_eq!(value["truncated"], json!(true));
}
#[test]
fn static_write_permissions_fail_closed_and_allow_only_all_enabled() {
    let mut settings = crate::commands::settings::Settings::default();
    assert!(validate_write_settings(&settings, false).is_err());
    settings.mcp_read_only = false;
    settings.mcp_allow_mutation = false;
    assert!(validate_write_settings(&settings, false).is_ok());
    settings.mcp_allow_mutation = true;
    assert!(validate_write_settings(&settings, true).is_err());
    assert!(validate_write_settings(&settings, false).is_ok());
    assert!(ensure_authorized(None).is_err());
}

#[tokio::test]
async fn structured_mutation_cannot_execute_without_approval() {
    let state = AppState::new();
    let result = call_tool_inner(
        "delete_row",
        json!({"conn_id":"test", "table":"users", "pk_column":"id", "pk_value":1}),
        &state,
        None,
    )
    .await
    .unwrap();
    assert_eq!(result["isError"], true);
    assert!(result["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("requires authorization"));
}

#[tokio::test]
async fn all_write_capable_tools_are_subject_to_approval() {
    let state = AppState::new();
    let driver = crate::drivers::postgres::PostgresDriver {
        pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db").unwrap(),
        schema: std::sync::RwLock::new("public".into()),
        type_cache: std::sync::RwLock::new(std::collections::HashMap::new()),
    };
    state.connections.lock().unwrap().insert(
        "c".into(),
        crate::state::ConnectionHandle {
            meta: ConnectionMeta {
                id: "c".into(),
                name: "test".into(),
                db_type: "postgres".into(),
            },
            driver: std::sync::Arc::new(driver),
            read_only: false,
            ssh_tunnel: None,
        },
    );
    for name in [
        "insert_row",
        "update_row",
        "delete_row",
        "apply_batch_edits",
        "mongo_insert_document",
        "mongo_update_documents",
        "mongo_delete_documents",
        "mongo_replace_document",
        "create_checkpoint",
    ] {
        assert!(
            requires_bound_write_driver(name, &json!({"conn_id":"c"}), &state).unwrap(),
            "{name}"
        );
    }
    for (name, args, expected) in [
        ("run_query", json!({"conn_id":"c", "sql":"SELECT 1"}), false),
        (
            "run_query",
            json!({"conn_id":"c", "sql":"DELETE FROM users"}),
            true,
        ),
        (
            "explain_query",
            json!({"conn_id":"c", "sql":"SELECT 1", "analyze":true}),
            true,
        ),
        (
            "explain_query",
            json!({"conn_id":"c", "sql":"DELETE FROM users"}),
            true,
        ),
        (
            "redis_command",
            json!({"conn_id":"c", "command":"GET key"}),
            false,
        ),
        (
            "redis_command",
            json!({"conn_id":"c", "command":"SET key value"}),
            true,
        ),
        (
            "mongo_aggregate",
            json!({"conn_id":"c", "pipeline_json":"[{\"$match\":{}}]"}),
            false,
        ),
        (
            "mongo_aggregate",
            json!({"conn_id":"c", "pipeline_json":"[{\"$out\":\"archive\"}]"}),
            true,
        ),
        (
            "mongo_aggregate",
            json!({"conn_id":"c", "pipeline_json":"[{\"$merge\":\"archive\"}]"}),
            true,
        ),
    ] {
        assert_eq!(
            requires_bound_write_driver(name, &args, &state).unwrap(),
            expected,
            "{name}: {args}"
        );
    }
    let approved = state.driver("c").unwrap();
    assert!(validate_approval_target(approved.as_ref()).is_ok());
    assert!(request_bound_driver(&state, "c", &approved).is_ok());
    let replacement = crate::drivers::postgres::PostgresDriver {
        pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/other").unwrap(),
        schema: std::sync::RwLock::new("public".into()),
        type_cache: std::sync::RwLock::new(std::collections::HashMap::new()),
    };
    state
        .connections
        .lock()
        .unwrap()
        .get_mut("c")
        .unwrap()
        .driver = std::sync::Arc::new(replacement);
    assert!(request_bound_driver(&state, "c", &approved).is_err());
}

#[tokio::test]
async fn mysql_writes_require_bound_database_and_pin_namespace() {
    let unbound = crate::drivers::mysql::MysqlDriver::new(
        sqlx::MySqlPool::connect_lazy("mysql://u@localhost").unwrap(),
    );
    assert!(validate_approval_target(&unbound)
        .unwrap_err()
        .contains("cannot be bound safely"));

    let bound = crate::drivers::mysql::MysqlDriver::new(
        sqlx::MySqlPool::connect_lazy("mysql://u@localhost/db").unwrap(),
    );
    assert!(validate_approval_target(&bound).is_ok());
    assert_eq!(bound.current_namespace().as_deref(), Some("db"));
}

fn result_with_rows(n: usize) -> QueryResult {
    QueryResult {
        columns: vec!["id".into()],
        rows: (0..n).map(|i| vec![json!(i)]).collect(),
        ..Default::default()
    }
}

#[test]
fn render_query_result_truncates_and_flags() {
    let out = render_query_result(&result_with_rows(MCP_MAX_ROWS + 5), MCP_MAX_ROWS).unwrap();
    let v: Value = serde_json::from_str(&out).unwrap();

    assert_eq!(v["rows"].as_array().unwrap().len(), MCP_MAX_ROWS);
    assert_eq!(v["row_count"], MCP_MAX_ROWS + 5);
    assert_eq!(v["truncated"], true);
    assert!(!out.contains('\n'), "output must be compact JSON");
}

#[test]
fn render_query_result_keeps_small_results_whole() {
    let out = render_query_result(&result_with_rows(3), MCP_MAX_ROWS).unwrap();
    let v: Value = serde_json::from_str(&out).unwrap();

    assert_eq!(v["rows"].as_array().unwrap().len(), 3);
    assert_eq!(v["truncated"], false);
}

#[test]
fn tool_definitions_exposes_all_31_tools() {
    let defs = tool_definitions();
    let arr = defs.as_array().expect("tools should be a JSON array");
    assert_eq!(arr.len(), 31, "Must expose exactly 31 MCP tools");

    let names: Vec<&str> = arr
        .iter()
        .map(|t| t["name"].as_str().expect("tool must have name"))
        .collect();

    assert!(names.contains(&"list_connections"));
    assert!(names.contains(&"connect_saved"));
    assert!(names.contains(&"create_connection"));
    assert!(names.contains(&"disconnect_connection"));
    assert!(names.contains(&"list_databases"));
    assert!(names.contains(&"list_schemas"));
    assert!(names.contains(&"list_tables"));
    assert!(names.contains(&"describe_table"));
    assert!(names.contains(&"describe_schema"));
    assert!(names.contains(&"list_indexes"));
    assert!(names.contains(&"list_foreign_keys"));
    assert!(names.contains(&"count_rows"));
    assert!(names.contains(&"run_query"));
    assert!(names.contains(&"mongo_query"));
    assert!(names.contains(&"mongo_count"));
    assert!(names.contains(&"insert_row"));
    assert!(names.contains(&"update_row"));
    assert!(names.contains(&"delete_row"));
    assert!(names.contains(&"apply_batch_edits"));
    assert!(names.contains(&"mongo_insert_document"));
    assert!(names.contains(&"mongo_update_documents"));
    assert!(names.contains(&"mongo_delete_documents"));
    assert!(names.contains(&"mongo_aggregate"));
    assert!(names.contains(&"mongo_replace_document"));
    assert!(names.contains(&"set_database"));
    assert!(names.contains(&"redis_command"));
    assert!(names.contains(&"explain_query"));
    assert!(names.contains(&"create_checkpoint"));
    assert!(names.contains(&"list_checkpoints"));
    assert!(names.contains(&"list_saved_queries"));
    assert!(names.contains(&"compare_schemas"));

    for tool_name in ["update_row", "delete_row"] {
        let tool = arr
            .iter()
            .find(|t| t["name"].as_str() == Some(tool_name))
            .expect("mutation tool schema");
        let props = tool["inputSchema"]["properties"]
            .as_object()
            .expect("properties object");
        assert!(props.contains_key("pk_columns"), "{tool_name} pk_columns");
        assert!(props.contains_key("pk_values"), "{tool_name} pk_values");
        let required = tool["inputSchema"]["required"]
            .as_array()
            .expect("required array");
        assert!(!required.iter().any(|v| v.as_str() == Some("pk_column")));
        assert!(!required.iter().any(|v| v.as_str() == Some("pk_value")));
    }
}

#[tokio::test]
async fn mongo_aggregate_fails_when_missing_args() {
    let state = AppState::new();
    let resp = call_tool("mongo_aggregate", json!({ "conn_id": "test_conn" }), &state)
        .await
        .unwrap();
    assert_eq!(resp["isError"], true);
    assert!(resp["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Missing collection"));
}

#[tokio::test]
async fn redis_command_fails_when_missing_command() {
    let state = AppState::new();
    let resp = call_tool("redis_command", json!({ "conn_id": "test_conn" }), &state)
        .await
        .unwrap();
    assert_eq!(resp["isError"], true);
    assert!(resp["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Missing command"));
}

#[tokio::test]
async fn call_tool_returns_error_for_unknown_tool() {
    let state = AppState::new();
    let resp = call_tool("non_existent_tool", json!({}), &state)
        .await
        .unwrap();
    assert_eq!(resp["isError"], true);
    assert!(resp["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Unknown tool: non_existent_tool"));
}

#[tokio::test]
async fn mutation_fails_when_missing_connection_id() {
    let state = AppState::new();
    let resp = call_tool(
        "update_row",
        json!({ "table": "users", "pk_column": "id", "pk_value": 1, "values": {} }),
        &state,
    )
    .await
    .unwrap();
    assert_eq!(resp["isError"], true);
    assert!(resp["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Missing conn_id"));
}

#[tokio::test]
async fn query_fails_when_missing_sql() {
    let state = AppState::new();
    let resp = call_tool("run_query", json!({ "conn_id": "test_conn" }), &state)
        .await
        .unwrap();
    assert_eq!(resp["isError"], true);
    assert!(resp["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Missing sql"));
}

#[tokio::test]
async fn schema_fails_when_missing_connection_id() {
    let state = AppState::new();
    let resp = call_tool("list_tables", json!({}), &state).await.unwrap();
    assert_eq!(resp["isError"], true);
    assert!(resp["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Missing conn_id"));
}

#[test]
fn blacklist_matches_qualified_unicode_hyphenated_and_quoted_table_names() {
    let blacklist = vec![
        "public.secret_audit_tokens".to_string(),
        "PAYMENTS".to_string(),
        "khách_hàng".to_string(),
        "my-table".to_string(),
    ];
    assert!(is_table_blacklisted(&blacklist, "secret_audit_tokens"));
    assert!(is_table_blacklisted(
        &blacklist,
        "audit.SECRET_AUDIT_TOKENS"
    ));
    assert!(is_table_blacklisted(&blacklist, "public.payments"));
    assert!(is_table_blacklisted(&blacklist, "KHÁCH_HÀNG"));
    assert!(is_table_blacklisted(&blacklist, r#"public."my-table""#));
    assert!(!is_table_blacklisted(&blacklist, "users"));

    assert_eq!(
        find_blacklisted_reference(
            &blacklist,
            "SELECT * FROM public.secret_audit_tokens LIMIT 5"
        ),
        Some("secret_audit_tokens".to_string())
    );
    assert_eq!(
        find_blacklisted_reference(&blacklist, "SELECT * FROM khách_hàng"),
        Some("khách_hàng".to_string())
    );
    assert_eq!(
        find_blacklisted_reference(&blacklist, r#"SELECT * FROM "my-table""#),
        Some("my-table".to_string())
    );
    assert_eq!(
        find_blacklisted_reference(&blacklist, "SELECT * FROM `my-table`"),
        Some("my-table".to_string())
    );
    assert_eq!(
        find_blacklisted_reference(&blacklist, "SELECT id, email FROM users"),
        None
    );
}
