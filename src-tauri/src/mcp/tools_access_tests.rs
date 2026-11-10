use super::*;
use crate::drivers::Driver;
use crate::error::AppError;
use crate::mcp::access::{AccessMode, Capability};
use crate::model::{
    ColumnInfo, IndexInfo, RefactorPreview, SchemaInfo, TableInfo, TableSchemaInfo,
};
use async_trait::async_trait;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

struct CountingDriver(Arc<AtomicUsize>);

#[async_trait]
impl Driver for CountingDriver {
    async fn ping(&self) -> Result<(), AppError> {
        unimplemented!()
    }
    async fn list_databases(&self) -> Result<Vec<String>, AppError> {
        unimplemented!()
    }
    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
        unimplemented!()
    }
    async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
        unimplemented!()
    }
    async fn describe_table(&self, _: &str) -> Result<Vec<ColumnInfo>, AppError> {
        unimplemented!()
    }
    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
        unimplemented!()
    }
    async fn get_refactor_preview(
        &self,
        _: &str,
        _: Option<&str>,
        _: &str,
    ) -> Result<RefactorPreview, AppError> {
        unimplemented!()
    }
    async fn list_indexes(&self, _: &str) -> Result<Vec<IndexInfo>, AppError> {
        unimplemented!()
    }
    async fn count_rows(&self, _: &str) -> Result<u64, AppError> {
        unimplemented!()
    }
    async fn run_query(&self, _: &str) -> Result<QueryResult, AppError> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(QueryResult::default())
    }
    async fn insert_row(&self, input: InsertRowInput) -> Result<QueryResult, AppError> {
        assert_eq!(input.namespace.as_deref(), Some("approved_db"));
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(QueryResult::default())
    }
    fn current_namespace(&self) -> Option<String> {
        Some("approved_db".into())
    }
    fn supports_mcp_write_approval(&self) -> bool {
        true
    }
}

fn write_mode(path: &std::path::Path, mode: AccessMode) {
    let mut settings = crate::commands::settings::Settings::default();
    settings.mcp_read_only = false;
    settings
        .mcp_access
        .as_mut()
        .unwrap()
        .global
        .insert(Capability::InsertData, mode);
    std::fs::write(
        path.join("settings.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
}

async fn next_approval(state: &AppState) -> String {
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            if let Some(id) = state.mcp_approvals.test_pending_ids().first() {
                return id.clone();
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("approval request")
}

#[test]
fn dispatcher_modes_run_in_an_isolated_configuration() {
    let path = std::env::temp_dir().join(format!("ed-mcp-integration-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&path).unwrap();
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "mcp::tools::access_tests::dispatcher_modes_child",
            "--nocapture",
        ])
        .env("TOOLSQL_TEST_CONFIG_DIR", &path)
        .env("ED_MCP_ACCESS_TEST_CHILD", "1")
        .output()
        .unwrap();
    std::fs::remove_dir_all(&path).unwrap();
    assert!(
        output.status.success(),
        "child failed: {}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[tokio::test]
async fn dispatcher_modes_child() {
    if std::env::var_os("ED_MCP_ACCESS_TEST_CHILD").is_none() {
        return;
    }
    let path = std::path::PathBuf::from(std::env::var_os("TOOLSQL_TEST_CONFIG_DIR").unwrap());
    let count = Arc::new(AtomicUsize::new(0));
    let state = AppState::new();
    state.connections.lock().unwrap().insert(
        "c".into(),
        crate::state::ConnectionHandle {
            meta: ConnectionMeta {
                id: "c".into(),
                name: "test".into(),
                db_type: "test".into(),
            },
            driver: Arc::new(CountingDriver(count.clone())),
            read_only: false,
            ssh_tunnel: None,
        },
    );
    let args = json!({"conn_id":"c", "table":"users", "values":{"id":1}});

    write_mode(&path, AccessMode::Disabled);
    assert_eq!(
        call_tool("insert_row", args.clone(), &state).await.unwrap()["isError"],
        true
    );
    assert_eq!(count.load(Ordering::SeqCst), 0);

    write_mode(&path, AccessMode::Auto);
    assert_eq!(
        call_tool("insert_row", args.clone(), &state).await.unwrap()["isError"],
        false
    );
    assert_eq!(count.load(Ordering::SeqCst), 1);

    write_mode(&path, AccessMode::Manual);
    let task = {
        let state = state.clone();
        let args = args.clone();
        tokio::spawn(async move { call_tool("insert_row", args, &state).await.unwrap() })
    };
    let id = next_approval(&state).await;
    assert_eq!(count.load(Ordering::SeqCst), 1);
    state.mcp_approvals.test_resolve(&id, false);
    assert_eq!(task.await.unwrap()["isError"], true);
    assert_eq!(count.load(Ordering::SeqCst), 1);

    let task = {
        let state = state.clone();
        let args = args.clone();
        tokio::spawn(async move { call_tool("insert_row", args, &state).await.unwrap() })
    };
    let id = next_approval(&state).await;
    state.mcp_approvals.test_resolve(&id, true);
    assert_eq!(task.await.unwrap()["isError"], false);
    assert_eq!(count.load(Ordering::SeqCst), 2);

    let task = {
        let state = state.clone();
        let args = args.clone();
        tokio::spawn(async move { call_tool("insert_row", args, &state).await.unwrap() })
    };
    let id = next_approval(&state).await;
    write_mode(&path, AccessMode::Auto);
    state.mcp_approvals.test_resolve(&id, true);
    assert_eq!(task.await.unwrap()["isError"], true);
    assert_eq!(count.load(Ordering::SeqCst), 2);

    write_mode(&path, AccessMode::Manual);
    let mut saved = crate::model::ConnectionConfig {
        id: "c".into(),
        name: "test".into(),
        db_type: "postgres".into(),
        host: "host-a".into(),
        ..Default::default()
    };
    std::fs::write(
        path.join("connections.json"),
        serde_json::to_vec(&[&saved]).unwrap(),
    )
    .unwrap();
    let task = {
        let state = state.clone();
        let args = args.clone();
        tokio::spawn(async move { call_tool("insert_row", args, &state).await.unwrap() })
    };
    let id = next_approval(&state).await;
    saved.host = "host-b".into();
    std::fs::write(
        path.join("connections.json"),
        serde_json::to_vec(&[&saved]).unwrap(),
    )
    .unwrap();
    state.mcp_approvals.test_resolve(&id, true);
    assert_eq!(task.await.unwrap()["isError"], true);
    assert_eq!(count.load(Ordering::SeqCst), 2);

    let mut settings = crate::commands::settings::Settings::default();
    settings.mcp_read_only = true;
    settings
        .mcp_access
        .as_mut()
        .unwrap()
        .global
        .insert(Capability::InsertData, AccessMode::Auto);
    std::fs::write(
        path.join("settings.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
    assert_eq!(
        call_tool("insert_row", args.clone(), &state).await.unwrap()["isError"],
        true
    );
    settings.mcp_read_only = false;
    settings.mcp_filter_mode = "whitelist".into();
    std::fs::write(
        path.join("settings.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
    assert_eq!(
        call_tool("insert_row", args.clone(), &state).await.unwrap()["isError"],
        true
    );
    assert_eq!(count.load(Ordering::SeqCst), 2);

    write_mode(&path, AccessMode::Manual);
    let task = {
        let state = state.clone();
        let args = args.clone();
        tokio::spawn(async move { call_tool("insert_row", args, &state).await.unwrap() })
    };
    let id = next_approval(&state).await;
    state
        .connections
        .lock()
        .unwrap()
        .get_mut("c")
        .unwrap()
        .driver = Arc::new(CountingDriver(count.clone()));
    state.mcp_approvals.test_resolve(&id, true);
    assert_eq!(task.await.unwrap()["isError"], true);
    assert_eq!(count.load(Ordering::SeqCst), 2);

    let mut settings = crate::commands::settings::Settings::default();
    settings
        .mcp_access
        .as_mut()
        .unwrap()
        .global
        .insert(Capability::ReadData, AccessMode::Manual);
    std::fs::write(
        path.join("settings.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
    let query = json!({"conn_id":"c", "sql":"SELECT 1"});
    let task = {
        let state = state.clone();
        let query = query.clone();
        tokio::spawn(async move { call_tool("run_query", query, &state).await.unwrap() })
    };
    let id = next_approval(&state).await;
    state.mcp_approvals.test_resolve(&id, true);
    assert_eq!(task.await.unwrap()["isError"], false);
    assert_eq!(count.load(Ordering::SeqCst), 3);
    let task = {
        let state = state.clone();
        tokio::spawn(async move { call_tool("run_query", query, &state).await.unwrap() })
    };
    let id = next_approval(&state).await;
    state
        .connections
        .lock()
        .unwrap()
        .get_mut("c")
        .unwrap()
        .driver = Arc::new(CountingDriver(count.clone()));
    state.mcp_approvals.test_resolve(&id, true);
    assert_eq!(task.await.unwrap()["isError"], true);
    assert_eq!(count.load(Ordering::SeqCst), 3);

    write_mode(&path, AccessMode::Auto);
    let rpc = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"insert_row","arguments":args}}).to_string();
    let mut raw_output = Vec::new();
    super::super::handle_raw_jsonrpc_line(&rpc, &mut raw_output, &state)
        .await
        .unwrap();
    let raw: Value = serde_json::from_slice(&raw_output).unwrap();
    assert_eq!(raw["result"]["isError"], false);
    let request = format!(
        "Host: 127.0.0.1\r\nContent-Length: {}\r\n\r\n{}",
        rpc.len(),
        rpc
    );
    let mut http_input = std::io::Cursor::new(request.into_bytes());
    let mut http_output = Vec::new();
    super::super::handle_http_request(
        "POST /mcp HTTP/1.1",
        &mut http_input,
        &mut http_output,
        &state,
    )
    .await
    .unwrap();
    let response = String::from_utf8(http_output).unwrap();
    let body = response.split("\r\n\r\n").nth(1).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap()["result"]["isError"],
        false
    );
    assert_eq!(count.load(Ordering::SeqCst), 5);
    write_mode(&path, AccessMode::Disabled);
    let mut denied = Vec::new();
    super::super::handle_raw_jsonrpc_line(&rpc, &mut denied, &state)
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&denied).unwrap()["result"]["isError"],
        true
    );
    assert_eq!(count.load(Ordering::SeqCst), 5);

    let mut settings = crate::commands::settings::Settings::default();
    settings.mcp_read_only = false;
    let access = settings.mcp_access.as_mut().unwrap();
    access
        .global
        .insert(Capability::ReadData, AccessMode::Disabled);
    access.global.insert(Capability::RawWrite, AccessMode::Auto);
    std::fs::write(
        path.join("settings.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
    let raw = json!({"conn_id":"c", "sql":"UPDATE users SET id = 2 RETURNING id"});
    assert_eq!(
        call_tool("run_query", raw.clone(), &state).await.unwrap()["isError"],
        true
    );
    assert_eq!(count.load(Ordering::SeqCst), 5);
    settings
        .mcp_access
        .as_mut()
        .unwrap()
        .global
        .insert(Capability::ReadData, AccessMode::Auto);
    std::fs::write(
        path.join("settings.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
    assert_eq!(
        call_tool("run_query", raw, &state).await.unwrap()["isError"],
        false
    );
    assert_eq!(count.load(Ordering::SeqCst), 6);

    settings
        .mcp_access
        .as_mut()
        .unwrap()
        .global
        .insert(Capability::CreateConnection, AccessMode::Auto);
    std::fs::write(
        path.join("settings.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
    let result = call_tool("create_connection", json!({"config": saved}), &state)
        .await
        .unwrap();
    assert_eq!(result["isError"], true);
    assert!(result["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("saved connection ID"));

    let log = std::fs::read_to_string(path.join("audit.jsonl")).unwrap();
    for outcome in ["automatic", "approved", "rejected", "denied"] {
        assert!(log.contains(outcome));
    }
    assert!(!log.contains("users"));
}
