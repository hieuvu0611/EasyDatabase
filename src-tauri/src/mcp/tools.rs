use std::time::Duration;

use serde_json::{json, Value};

use super::audit;
use crate::model::{
    BatchEditInput, ConnectionConfig, ConnectionMeta, DeleteDocumentInput, DeleteRowInput,
    InsertDocumentInput, InsertRowInput, QueryResult, ReplaceDocumentInput, UpdateDocumentInput,
    UpdateRowInput,
};
use crate::state::AppState;

/// Max rows returned to an MCP client per query (keeps LLM context small).
const MCP_MAX_ROWS: usize = 200;
/// Upper bound on how long an MCP query may run before the tool gives up.
const MCP_QUERY_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) async fn execute_classified_query(
    driver: &dyn crate::drivers::Driver,
    namespace: Option<&str>,
    query: &str,
    is_read: bool,
) -> Result<QueryResult, crate::error::AppError> {
    if is_read {
        driver.run_read_only_query_in(namespace, query).await
    } else {
        driver.run_query_in(namespace, query).await
    }
}

#[path = "tool_defs.rs"]
mod tool_defs;
pub use self::tool_defs::tool_definitions;
#[path = "tool_handlers.rs"]
mod tool_handlers;
use self::tool_handlers::*;

// ── Permission & Protected List Guards ────────────────────────────────────────

/// Check if a connection is allowed under current MCP Protected List settings.
async fn is_connection_mcp_allowed(conn_id: &str) -> Result<bool, String> {
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;

    if settings.mcp_filter_mode != "whitelist" {
        return Ok(true);
    }

    if settings
        .mcp_allowed_connections
        .iter()
        .any(|id| id == conn_id || id.eq_ignore_ascii_case(conn_id))
    {
        return Ok(true);
    }

    // Check if the connection belongs to an allowed group or matches by name/id
    if let Ok(saved) = crate::commands::connection::load_saved_connections().await {
        if let Some(conn) = saved
            .iter()
            .find(|c| c.id == conn_id || c.name.eq_ignore_ascii_case(conn_id))
        {
            if settings
                .mcp_allowed_connections
                .iter()
                .any(|id| id == &conn.id || id.eq_ignore_ascii_case(&conn.name))
            {
                return Ok(true);
            }
            if let Some(ref grp) = conn.group {
                if !grp.is_empty()
                    && settings
                        .mcp_allowed_groups
                        .iter()
                        .any(|g| g == grp || g.eq_ignore_ascii_case(grp))
                {
                    return Ok(true);
                }
            }
        }
    }

    Ok(false)
}

/// Enforces that the target connection is permitted by the MCP Protected List.
async fn ensure_connection_mcp_allowed(conn_id: &str) -> Result<(), String> {
    if !is_connection_mcp_allowed(conn_id).await? {
        return Err(format!(
            "Access denied: Database connection '{conn_id}' is not in the MCP protected list. \
             Add it or its group to the allowed list in EasyDatabase Settings > MCP Server."
        ));
    }
    Ok(())
}

/// Dual-layer check: verifies global MCP read-only setting, per-connection read-only flag, and protected list.
async fn check_write_permission(state: &AppState, conn_id: &str) -> Result<(), String> {
    ensure_connection_mcp_allowed(conn_id).await?;

    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;
    validate_write_settings(&settings, state.is_read_only(conn_id))
}

fn validate_write_settings(
    settings: &crate::commands::settings::Settings,
    connection_read_only: bool,
) -> Result<(), String> {
    if settings.mcp_read_only {
        return Err("Write operations are disabled in MCP read-only mode. \
             Disable read-only mode in EasyDatabase Settings to allow modifications."
            .to_string());
    }
    if !settings.mcp_allow_mutation {
        return Err(
            "Data mutation operations are disabled in EasyDatabase Settings > MCP Server. \
             Enable 'Data Mutation' in Settings to allow modifying database rows or documents."
                .to_string(),
        );
    }
    if connection_read_only {
        return Err("This database connection was opened in Read-Only mode. \
             Modifications are blocked on this connection."
            .to_string());
    }
    Ok(())
}

/// Verifies that data querying (SELECT / Read queries) is enabled in MCP settings.
async fn check_query_permission(conn_id: &str) -> Result<(), String> {
    ensure_connection_mcp_allowed(conn_id).await?;
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;
    if !settings.mcp_allow_query {
        return Err("Data querying is disabled in MCP settings. \
             Enable 'Data Querying' in EasyDatabase Settings > MCP Server to allow running queries."
            .to_string());
    }
    Ok(())
}

/// Verifies that schema/metadata exploration is enabled in MCP settings.
async fn check_schema_permission(conn_id: &str) -> Result<(), String> {
    ensure_connection_mcp_allowed(conn_id).await?;
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;
    if !settings.mcp_allow_schema {
        return Err("Schema exploration is disabled in MCP settings. \
             Enable 'Schema & Metadata Inspection' in EasyDatabase Settings > MCP Server to allow inspecting tables, columns, and schemas."
            .to_string());
    }
    Ok(())
}

/// Verifies that connection session management is enabled in MCP settings.
async fn check_connection_management_permission() -> Result<(), String> {
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;
    if settings.mcp_read_only {
        return Err("Connection management is disabled in MCP read-only mode.".to_string());
    }
    if !settings.mcp_allow_connection_management {
        return Err("Connection management is disabled in MCP settings. \
             Enable 'Connection Management' in EasyDatabase Settings > MCP Server to allow opening, connecting, or closing connections."
            .to_string());
    }
    Ok(())
}

fn short_table_name(name: &str) -> String {
    let trimmed = name.trim();
    let mut last_dot = None;
    let mut quote: Option<char> = None;
    for (idx, ch) in trimmed.char_indices() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => {}
            None => match ch {
                '"' | '`' | '\'' => quote = Some(ch),
                '[' => quote = Some(']'),
                '.' => last_dot = Some(idx),
                _ => {}
            },
        }
    }
    let tail = last_dot.map_or(trimmed, |idx| &trimmed[idx + 1..]).trim();
    tail.trim_matches(|c| matches!(c, '"' | '`' | '\'' | '[' | ']'))
        .trim()
        .to_lowercase()
}

pub(crate) fn is_table_blacklisted(blacklist: &[String], table_name: &str) -> bool {
    let target = short_table_name(table_name);
    !target.is_empty()
        && blacklist
            .iter()
            .map(|b| short_table_name(b))
            .any(|b| !b.is_empty() && b == target)
}

pub(crate) fn find_blacklisted_reference(blacklist: &[String], text: &str) -> Option<String> {
    if blacklist.is_empty() {
        return None;
    }
    let blocked: std::collections::HashSet<String> = blacklist
        .iter()
        .map(|b| short_table_name(b))
        .filter(|b| !b.is_empty())
        .collect();
    if blocked.is_empty() {
        return None;
    }
    let lower = text.to_lowercase();
    for token in lower.split(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '$' | '-'))) {
        let trimmed = token.trim_matches('-');
        if !trimmed.is_empty() && blocked.contains(trimmed) {
            return Some(trimmed.to_string());
        }
    }
    for word in lower.split(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '$'))) {
        if !word.is_empty() && blocked.contains(word) {
            return Some(word.to_string());
        }
    }
    for entry in &blocked {
        if !entry
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '$' | '-'))
            && lower.contains(entry.as_str())
        {
            return Some(entry.clone());
        }
    }
    None
}

pub(super) async fn load_table_blacklist() -> Vec<String> {
    crate::commands::settings::load_settings_internal()
        .await
        .map(|s| s.ai.context_blacklist_tables)
        .unwrap_or_default()
}

pub(super) async fn ensure_table_not_blacklisted(table: &str) -> Result<(), String> {
    let blacklist = load_table_blacklist().await;
    if is_table_blacklisted(&blacklist, table) {
        return Err(format!(
            "Access denied: Table '{table}' is hidden by EasyDatabase AI privacy settings (context_blacklist_tables)."
        ));
    }
    Ok(())
}

pub(super) async fn ensure_query_not_blacklisted(query: &str) -> Result<(), String> {
    let blacklist = load_table_blacklist().await;
    if let Some(table) = find_blacklisted_reference(&blacklist, query) {
        return Err(format!(
            "Access denied: Query references table '{table}' which is hidden by EasyDatabase AI privacy settings (context_blacklist_tables)."
        ));
    }
    Ok(())
}

async fn ensure_args_not_blacklisted(args: &Value) -> Result<(), String> {
    if let Some(table) = args.get("table").and_then(Value::as_str) {
        ensure_table_not_blacklisted(table).await?;
    }
    if let Some(collection) = args.get("collection").and_then(Value::as_str) {
        ensure_table_not_blacklisted(collection).await?;
    }
    if let Some(sql) = args.get("sql").and_then(Value::as_str) {
        ensure_query_not_blacklisted(sql).await?;
    }
    if let Some(pipeline) = args.get("pipeline_json").and_then(Value::as_str) {
        ensure_query_not_blacklisted(pipeline).await?;
    }
    if let Some(command) = args.get("command").and_then(Value::as_str) {
        ensure_query_not_blacklisted(command).await?;
    }
    Ok(())
}

// ── Tool dispatcher ───────────────────────────────────────────────────────────

pub async fn call_tool(name: &str, mut args: Value, state: &AppState) -> Result<Value, String> {
    let needs_approval = match mutation_requires_approval(name, &args, state) {
        Ok(value) => value,
        Err(error) => return Ok(tool_error(&error)),
    };
    if !needs_approval {
        return call_tool_inner(name, args, state, None).await;
    }

    let request_id = uuid::Uuid::new_v4().to_string();
    audit::append(&request_id, name, "requested")
        .await
        .map_err(|e| format!("MCP audit unavailable; operation was not executed: {e}"))?;
    let conn_id = args["conn_id"]
        .as_str()
        .ok_or("Missing conn_id")?
        .to_owned();
    if let Err(error) = ensure_args_not_blacklisted(&args).await {
        audit::append(&request_id, name, "denied")
            .await
            .map_err(|e| format!("MCP operation was denied; audit failed: {e}"))?;
        return Ok(tool_error(&error));
    }
    let permission = check_write_permission(state, &conn_id).await;
    let target = state.connection_target(&conn_id).map_err(|e| e.0);
    let decision = match (permission, target) {
        (Err(error), _) | (_, Err(error)) => Err(error),
        (Ok(()), Ok((meta, driver))) => {
            if let Err(error) = validate_approval_target(driver.as_ref()) {
                audit::append(&request_id, name, "denied")
                    .await
                    .map_err(|e| format!("MCP operation was denied; audit failed: {e}"))?;
                return Ok(tool_error(&error));
            }
            // Bind implicit namespace before presenting the request for approval.
            if extract_namespace(&args).is_none() {
                if let (Some(namespace), Some(object)) =
                    (driver.current_namespace(), args.as_object_mut())
                {
                    object.insert("namespace".into(), Value::String(namespace));
                }
            }
            match state
                .mcp_approvals
                .request(name, &meta.name, &meta.db_type, args.clone())
                .await
            {
                Ok(true) => {
                    // Recheck settings and identity after the user has reviewed the request.
                    match check_write_permission(state, &conn_id).await {
                        Err(error) => Err(error),
                        Ok(()) => match state.driver(&conn_id) {
                            Ok(current) if std::sync::Arc::ptr_eq(&driver, &current) => Ok(driver),
                            Ok(_) => Err("Connection changed while awaiting MCP approval".into()),
                            Err(error) => Err(error.0),
                        },
                    }
                }
                Ok(false) => Err("MCP operation rejected by user".into()),
                Err(error) => Err(error),
            }
        }
    };
    let driver = match decision {
        Ok(driver) => driver,
        Err(error) => {
            audit::append(&request_id, name, "denied")
                .await
                .map_err(|e| format!("MCP operation was denied; audit failed: {e}"))?;
            return Ok(tool_error(&error));
        }
    };
    audit::append(&request_id, name, "approved")
        .await
        .map_err(|e| format!("MCP audit unavailable; operation was not executed: {e}"))?;
    let result = call_tool_inner(name, args, state, Some(driver)).await;
    let outcome = match &result {
        Ok(value) if value["isError"] == false => "succeeded",
        _ => "failed_or_unknown",
    };
    audit::append(&request_id, name, outcome)
        .await
        .map_err(|e| {
            format!("MCP operation may have executed, but recording its outcome failed: {e}")
        })?;
    result
}

fn tool_error(message: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": message }], "isError": true })
}

fn validate_approval_target(driver: &dyn crate::drivers::Driver) -> Result<(), String> {
    if !driver.supports_mcp_write_approval() {
        return Err("MCP writes are unavailable for this connection because the target database cannot be bound safely.".into());
    }
    Ok(())
}

fn mutation_requires_approval(name: &str, args: &Value, state: &AppState) -> Result<bool, String> {
    // Missing required arguments are handled by the tool itself, before any side effect.
    if args["conn_id"].as_str().is_none() {
        return Ok(false);
    }
    match name {
        "insert_row"
        | "update_row"
        | "delete_row"
        | "apply_batch_edits"
        | "mongo_insert_document"
        | "mongo_update_documents"
        | "mongo_delete_documents"
        | "mongo_replace_document"
        | "create_checkpoint" => Ok(true),
        "run_query" | "explain_query" => {
            let Some(sql) = args["sql"].as_str() else {
                return Ok(false);
            };
            let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
            let driver = state.driver(conn_id).map_err(|e| e.0)?;
            Ok(
                (name == "explain_query" && args["analyze"].as_bool().unwrap_or(false))
                    || !driver.is_read_only_query(sql),
            )
        }
        "redis_command" => Ok(args["command"]
            .as_str()
            .is_some_and(|command| !crate::drivers::is_read_only_redis_command(command))),
        "mongo_aggregate" => Ok(args["pipeline_json"]
            .as_str()
            .is_some_and(pipeline_has_write_stage)),
        _ => Ok(false),
    }
}

fn ensure_approved(
    driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<(), String> {
    if driver.is_none() {
        return Err("MCP write requires approval; retry the request".into());
    }
    Ok(())
}

fn request_driver(
    state: &AppState,
    conn_id: &str,
    approved: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<std::sync::Arc<dyn crate::drivers::Driver>, String> {
    let current = state.driver(conn_id).map_err(|e| e.0)?;
    if approved.is_some_and(|driver| !std::sync::Arc::ptr_eq(driver, &current)) {
        return Err("Connection changed while processing MCP approval".into());
    }
    Ok(current)
}

async fn call_tool_inner(
    name: &str,
    args: Value,
    state: &AppState,
    approved_driver: Option<std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<Value, String> {
    let result = match name {
        // Connection & Session Management
        "list_connections" => tool_list_connections(state).await,
        "connect_saved" => tool_connect_saved(args, state).await,
        "create_connection" => tool_create_connection(args, state).await,
        "disconnect_connection" => tool_disconnect_connection(args, state).await,

        // Discovery & Schema
        "list_databases" => tool_list_databases(args, state).await,
        "list_schemas" => tool_list_schemas(args, state).await,
        "list_tables" => tool_list_tables(args, state).await,
        "describe_table" => tool_describe_table(args, state).await,
        "describe_schema" => tool_describe_schema(args, state).await,
        "list_indexes" => tool_list_indexes(args, state).await,
        "list_foreign_keys" => tool_list_foreign_keys(args, state).await,
        "count_rows" => tool_count_rows(args, state).await,

        // Query
        "run_query" => tool_run_query(args, state, approved_driver.as_ref()).await,
        "mongo_query" => tool_mongo_query(args, state).await,
        "mongo_count" => tool_mongo_count(args, state).await,

        // Safe SQL Mutations
        "insert_row" => tool_insert_row(args, state, approved_driver.as_ref()).await,
        "update_row" => tool_update_row(args, state, approved_driver.as_ref()).await,
        "delete_row" => tool_delete_row(args, state, approved_driver.as_ref()).await,
        "apply_batch_edits" => tool_apply_batch_edits(args, state, approved_driver.as_ref()).await,

        // MongoDB Mutations & Aggregations
        "mongo_insert_document" => {
            tool_mongo_insert_document(args, state, approved_driver.as_ref()).await
        }
        "mongo_update_documents" => {
            tool_mongo_update_documents(args, state, approved_driver.as_ref()).await
        }
        "mongo_delete_documents" => {
            tool_mongo_delete_documents(args, state, approved_driver.as_ref()).await
        }
        "mongo_replace_document" => {
            tool_mongo_replace_document(args, state, approved_driver.as_ref()).await
        }
        "mongo_aggregate" => tool_mongo_aggregate(args, state, approved_driver.as_ref()).await,

        // Database Session & Redis
        "set_database" => tool_set_database(args, state).await,
        "redis_command" => tool_redis_command(args, state, approved_driver.as_ref()).await,

        // Query Performance & Plan
        "explain_query" => tool_explain_query(args, state, approved_driver.as_ref()).await,

        // EasyDatabase Checkpoint, Saved Queries & Schema Diff
        "create_checkpoint" => tool_create_checkpoint(args, state, approved_driver.as_ref()).await,
        "list_checkpoints" => tool_list_checkpoints(args, state).await,
        "list_saved_queries" => tool_list_saved_queries().await,
        "compare_schemas" => tool_compare_schemas(args, state).await,

        other => Err(format!("Unknown tool: {other}")),
    };

    // Wrap in MCP content envelope
    match result {
        Ok(text) => Ok(json!({
            "content": [{ "type": "text", "text": text }],
            "isError": false
        })),
        Err(msg) => Ok(json!({
            "content": [{ "type": "text", "text": msg }],
            "isError": true
        })),
    }
}

// ── Session & Discovery implementations ───────────────────────────────────────

async fn tool_list_connections(state: &AppState) -> Result<String, String> {
    let metas: Vec<ConnectionMeta> = {
        let conns = state.connections.lock().map_err(|e| e.to_string())?;
        conns.values().map(|e| e.meta.clone()).collect()
    };
    let mut allowed = Vec::new();
    for meta in metas {
        if is_connection_mcp_allowed(&meta.id).await.unwrap_or(false) {
            allowed.push(meta);
        }
    }
    Ok(serde_json::to_string_pretty(&allowed).unwrap_or_default())
}

async fn tool_connect_saved(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    check_connection_management_permission().await?;
    let saved = crate::commands::connection::load_saved_connections()
        .await
        .map_err(|e| e.0)?;
    let target = saved
        .into_iter()
        .find(|c| c.id == conn_id || c.name.eq_ignore_ascii_case(conn_id))
        .ok_or_else(|| format!("Saved connection '{conn_id}' not found in EasyDatabase"))?;

    ensure_connection_mcp_allowed(&target.id).await?;

    // Check if already active
    {
        let conns = state.connections.lock().map_err(|e| e.to_string())?;
        if let Some(active) = conns.get(&target.id) {
            return Ok(serde_json::to_string_pretty(&json!({
                "id": active.meta.id,
                "name": active.meta.name,
                "db_type": active.meta.db_type,
                "status": "already_connected"
            }))
            .unwrap_or_default());
        }
    }

    let meta = crate::commands::connection::connect_internal(target, state)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&json!({
        "id": meta.id,
        "name": meta.name,
        "db_type": meta.db_type,
        "status": "connected"
    }))
    .unwrap_or_default())
}

async fn tool_create_connection(args: Value, state: &AppState) -> Result<String, String> {
    let config_val = args.get("config").ok_or("Missing config object")?;
    check_connection_management_permission().await?;
    let mut config: ConnectionConfig = serde_json::from_value(config_val.clone())
        .map_err(|e| format!("Invalid connection config: {e}"))?;

    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;

    if config.id.is_empty() {
        config.id = uuid::Uuid::new_v4().to_string();
    }

    if settings.mcp_filter_mode == "whitelist" {
        let is_allowed_id = settings
            .mcp_allowed_connections
            .iter()
            .any(|id| id == &config.id);
        let is_allowed_grp = config
            .group
            .as_ref()
            .is_some_and(|g| !g.is_empty() && settings.mcp_allowed_groups.iter().any(|ag| ag == g));
        if !is_allowed_id && !is_allowed_grp {
            return Err("Access denied: New connection does not match any allowed ID or Group in MCP protected list.".into());
        }
    }

    let meta = crate::commands::connection::connect_internal(config, state)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&json!({
        "id": meta.id,
        "name": meta.name,
        "db_type": meta.db_type,
        "status": "connected"
    }))
    .unwrap_or_default())
}

async fn tool_disconnect_connection(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    check_connection_management_permission().await?;
    ensure_connection_mcp_allowed(conn_id).await?;
    crate::commands::connection::disconnect_internal(conn_id, state).map_err(|e| e.0)?;
    Ok(json!({ "id": conn_id, "status": "disconnected" }).to_string())
}

fn extract_namespace(args: &Value) -> Option<String> {
    args.get("namespace")
        .or_else(|| args.get("schema"))
        .or_else(|| args.get("database"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

async fn tool_list_databases(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    check_schema_permission(conn_id).await?;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let dbs = driver.list_databases().await.map_err(|e| e.0)?;
    Ok(serde_json::to_string(&dbs).unwrap_or_default())
}

async fn tool_list_schemas(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let schemas = driver
        .list_schemas_in(namespace.as_deref())
        .await
        .map_err(|e| e.0)?;
    let names: Vec<&str> = schemas.iter().map(|s| s.name.as_str()).collect();
    Ok(serde_json::to_string(&names).unwrap_or_default())
}

async fn tool_list_tables(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    let blacklist = load_table_blacklist().await;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let mut listing = driver
        .list_table_listing_in(namespace.as_deref())
        .await
        .map_err(|e| e.0)?;
    listing
        .tables
        .retain(|t| !is_table_blacklisted(&blacklist, &t.name));
    Ok(table_listing_json(&listing))
}

/// The plain name array, or an object with a note when the engine capped the list so the
/// caller does not treat a partial list as complete.
fn table_listing_json(listing: &crate::model::TableListing) -> String {
    let names: Vec<&str> = listing.tables.iter().map(|t| t.name.as_str()).collect();
    let value = if listing.truncated {
        json!({
            "tables": names,
            "truncated": true,
            "note": format!("Only the first {} names are listed; more exist.", names.len()),
        })
    } else {
        json!(names)
    };
    value.to_string()
}

async fn tool_describe_table(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;

    let columns = driver
        .describe_table_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    let cols: Vec<Value> = columns
        .into_iter()
        .map(|c| {
            json!({
                "name":     c.name,
                "type":     c.data_type,
                "nullable": c.nullable,
                "is_pk":    c.is_pk,
            })
        })
        .collect();

    Ok(serde_json::to_string_pretty(&cols).unwrap_or_default())
}

async fn tool_describe_schema(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    let blacklist = load_table_blacklist().await;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let mut schema = driver
        .describe_schema_in(namespace.as_deref())
        .await
        .map_err(|e| e.0)?;
    schema.retain(|t| !is_table_blacklisted(&blacklist, &t.table_name));
    Ok(serde_json::to_string_pretty(&schema).unwrap_or_default())
}

async fn tool_list_indexes(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let indexes = driver
        .list_indexes_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&indexes).unwrap_or_default())
}

async fn tool_list_foreign_keys(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let blacklist = load_table_blacklist().await;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let mut fks = driver
        .list_foreign_keys_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    fks.retain(|fk| !is_table_blacklisted(&blacklist, &fk.referenced_table));
    Ok(serde_json::to_string_pretty(&fks).unwrap_or_default())
}

async fn tool_count_rows(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_query_permission(conn_id).await?;
    ensure_table_not_blacklisted(table).await?;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let count = driver
        .count_rows_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    Ok(json!({ "table": table, "row_count": count }).to_string())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
#[path = "tools_tests.rs"]
mod tests;
