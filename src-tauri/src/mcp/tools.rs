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
#[path = "schema_handlers.rs"]
mod schema_handlers;
use self::schema_handlers::*;
#[path = "connection_handlers.rs"]
mod connection_handlers;
use self::connection_handlers::*;

// ── Permission & Protected List Guards ────────────────────────────────────────

/// Check if a connection is allowed under current MCP Protected List settings.
async fn is_connection_mcp_allowed(conn_id: &str) -> Result<bool, String> {
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;

    match settings.mcp_filter_mode.as_str() {
        "all" => return Ok(true),
        "whitelist" => {}
        _ => return Err("Invalid MCP connection filter mode".into()),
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
    if connection_read_only {
        return Err("This database connection was opened in Read-Only mode. \
             Modifications are blocked on this connection."
            .to_string());
    }
    Ok(())
}

/// Verifies that data querying (SELECT / Read queries) is enabled in MCP settings.
async fn check_query_permission(conn_id: &str) -> Result<(), String> {
    ensure_connection_mcp_allowed(conn_id).await
}

/// Verifies that schema/metadata exploration is enabled in MCP settings.
async fn check_schema_permission(conn_id: &str) -> Result<(), String> {
    ensure_connection_mcp_allowed(conn_id).await
}

/// Verifies that connection session management is enabled in MCP settings.
async fn check_connection_management_permission() -> Result<(), String> {
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;
    if settings.mcp_read_only {
        return Err("Connection management is disabled in MCP read-only mode.".to_string());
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

pub(super) async fn load_table_blacklist() -> Result<Vec<String>, String> {
    crate::commands::settings::load_settings_internal()
        .await
        .map(|s| s.ai.context_blacklist_tables)
        .map_err(|error| error.0)
}

pub(super) async fn ensure_table_not_blacklisted(table: &str) -> Result<(), String> {
    let blacklist = load_table_blacklist().await?;
    if is_table_blacklisted(&blacklist, table) {
        return Err(format!(
            "Access denied: Table '{table}' is hidden by EasyDatabase AI privacy settings (context_blacklist_tables)."
        ));
    }
    Ok(())
}

pub(super) async fn ensure_query_not_blacklisted(query: &str) -> Result<(), String> {
    let blacklist = load_table_blacklist().await?;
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
    if let Err(error) = validate_required_arguments(name, &args) {
        return Ok(tool_error(&error));
    }
    let request_id = uuid::Uuid::new_v4().to_string();
    audit::append(&request_id, name, "requested")
        .await
        .map_err(|e| format!("MCP audit unavailable; operation was not executed: {e}"))?;
    let prepare = async {
        super::access_runtime::normalize_args(name, &mut args).await?;
        ensure_args_not_blacklisted(&args).await?;
        let mut namespace_driver = None;
        if name == "compare_schemas" {
            for (id_field, namespace_field) in [
                ("source_conn_id", "source_namespace"),
                ("target_conn_id", "target_namespace"),
            ] {
                let id = args[id_field]
                    .as_str()
                    .ok_or_else(|| format!("Missing {id_field}"))?;
                let driver = state.driver(id).map_err(|e| e.0)?;
                let namespace = driver
                    .current_namespace()
                    .ok_or("Cannot bind schema comparison to a database namespace")?;
                args.as_object_mut()
                    .ok_or("MCP arguments must be an object")?
                    .insert(namespace_field.into(), Value::String(namespace));
            }
        } else if !matches!(
            name,
            "connect_saved" | "disconnect_connection" | "list_checkpoints"
        ) && extract_namespace(&args).is_none()
        {
            if let Some(id) = args.get("conn_id").and_then(Value::as_str) {
                let driver = state.driver(id).map_err(|error| error.0)?;
                if let Some(namespace) = driver.current_namespace() {
                    args.as_object_mut()
                        .ok_or("MCP arguments must be an object")?
                        .insert("namespace".into(), Value::String(namespace));
                    namespace_driver = Some(driver);
                }
            }
        }
        let context = super::access_runtime::prepare(name, &args, state).await?;
        if name == "compare_schemas" {
            for (id_field, namespace_field) in [
                ("source_conn_id", "source_namespace"),
                ("target_conn_id", "target_namespace"),
            ] {
                let id = args[id_field]
                    .as_str()
                    .ok_or_else(|| format!("Missing {id_field}"))?;
                if context.namespace(id) != args[namespace_field].as_str() {
                    return Err("Connection changed while binding schema comparison".into());
                }
            }
        }
        if let Some(expected) = namespace_driver {
            let current = context
                .driver(args["conn_id"].as_str().ok_or("Missing conn_id")?)
                .ok_or("Connection changed during MCP authorization")?;
            if !std::sync::Arc::ptr_eq(&expected, &current) {
                return Err("Connection changed during MCP authorization".into());
            }
        }
        if context.needs_write_driver() {
            let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
            let driver = context
                .driver(conn_id)
                .ok_or("Connection changed during MCP authorization")?;
            validate_approval_target(driver.as_ref())?;
        }
        if context.mode == super::access::AccessMode::Disabled {
            return Err("MCP capability is disabled for this request".into());
        }
        Ok::<_, String>(context)
    }
    .await;
    let context = match prepare {
        Ok(value) => value,
        Err(error) => {
            audit::append(&request_id, name, "denied")
                .await
                .map_err(|e| format!("MCP operation was denied; audit failed: {e}"))?;
            return Ok(tool_error(&error));
        }
    };
    if context.mode == super::access::AccessMode::Manual {
        let mut review_args = args.clone();
        redact_secrets(&mut review_args);
        let decision = state
            .mcp_approvals
            .request(
                name,
                &context.target_names(),
                &context.target_engines(),
                review_args,
            )
            .await;
        let error = match decision {
            Ok(true) => None,
            Ok(false) => Some(("rejected", "MCP operation rejected by user".to_string())),
            Err(error) if error.contains("timed out") => Some(("timed_out", error)),
            Err(error) => Some(("denied", error)),
        };
        if let Some((outcome, error)) = error {
            audit::append(&request_id, name, outcome)
                .await
                .map_err(|e| format!("MCP operation was denied; audit failed: {e}"))?;
            return Ok(tool_error(&error));
        }
    }
    let current = match super::access_runtime::prepare(name, &args, state).await {
        Ok(current) if context.matches(&current) => Ok(current),
        Ok(_) => Err("MCP permissions or connection changed; retry the request".to_string()),
        Err(error) => Err(error),
    };
    let current = match current {
        Ok(current) => current,
        Err(error) => {
            audit::append(&request_id, name, "denied")
                .await
                .map_err(|e| format!("MCP operation was denied; audit failed: {e}"))?;
            return Ok(tool_error(&error));
        }
    };
    let decision = if context.mode == super::access::AccessMode::Manual {
        "approved"
    } else {
        "automatic"
    };
    audit::append(&request_id, name, decision)
        .await
        .map_err(|e| format!("MCP audit unavailable; operation was not executed: {e}"))?;
    let final_context = match super::access_runtime::prepare(name, &args, state).await {
        Ok(final_context) if current.matches(&final_context) => final_context,
        result => {
            let message = match result {
                Ok(_) => "MCP permissions or connection changed; retry the request".to_string(),
                Err(error) => error,
            };
            audit::append(&request_id, name, "denied")
                .await
                .map_err(|e| format!("MCP operation was denied; audit failed: {e}"))?;
            return Ok(tool_error(&message));
        }
    };
    let result = call_tool_inner(name, args, state, Some(&final_context)).await;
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

fn validate_required_arguments(name: &str, args: &Value) -> Result<(), String> {
    let definitions = tool_definitions();
    let tools = definitions
        .as_array()
        .ok_or("Invalid MCP tool definitions")?;
    let tool = tools
        .iter()
        .find(|tool| tool["name"].as_str() == Some(name))
        .ok_or_else(|| format!("Unknown tool: {name}"))?;
    let object = args.as_object().ok_or("MCP arguments must be an object")?;
    if let Some(required) = tool["inputSchema"]["required"].as_array() {
        for field in required {
            let field = field.as_str().ok_or("Invalid MCP tool definition")?;
            if !object.contains_key(field) || object[field].is_null() {
                return Err(format!("Missing {field}"));
            }
        }
    }
    Ok(())
}

fn redact_secrets(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, value) in map {
                if matches!(
                    key.to_ascii_lowercase().as_str(),
                    "password"
                        | "connection_string"
                        | "private_key"
                        | "api_key"
                        | "token"
                        | "passphrase"
                        | "key_passphrase"
                        | "secret"
                        | "secret_key"
                ) {
                    *value = Value::String("[redacted]".into());
                } else {
                    redact_secrets(value);
                }
            }
        }
        Value::Array(values) => {
            for value in values {
                redact_secrets(value);
            }
        }
        _ => {}
    }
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

#[cfg(test)]
fn requires_bound_write_driver(name: &str, args: &Value, state: &AppState) -> Result<bool, String> {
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

fn ensure_authorized(
    authorization: Option<&super::access_runtime::RequestContext>,
) -> Result<(), String> {
    if authorization.is_none() {
        return Err("MCP write requires authorization; retry the request".into());
    }
    Ok(())
}

fn request_bound_driver(
    state: &AppState,
    conn_id: &str,
    expected: &std::sync::Arc<dyn crate::drivers::Driver>,
) -> Result<std::sync::Arc<dyn crate::drivers::Driver>, String> {
    let current = state.driver(conn_id).map_err(|e| e.0)?;
    if !std::sync::Arc::ptr_eq(expected, &current) {
        return Err("Connection changed while processing MCP authorization".into());
    }
    Ok(expected.clone())
}

fn request_driver(
    state: &AppState,
    conn_id: &str,
    authorization: Option<&super::access_runtime::RequestContext>,
) -> Result<std::sync::Arc<dyn crate::drivers::Driver>, String> {
    let expected = authorization
        .and_then(|context| context.driver(conn_id))
        .ok_or("MCP connection was not authorized")?;
    request_bound_driver(state, conn_id, &expected)
}

async fn call_tool_inner(
    name: &str,
    args: Value,
    state: &AppState,
    authorization: Option<&super::access_runtime::RequestContext>,
) -> Result<Value, String> {
    let result = match name {
        // Connection & Session Management
        "list_connections" => tool_list_connections(state).await,
        "connect_saved" => tool_connect_saved(args, state, authorization).await,
        "create_connection" => tool_create_connection(args, state).await,
        "disconnect_connection" => tool_disconnect_connection(args, state, authorization).await,

        // Discovery & Schema
        "list_databases" => tool_list_databases(args, state, authorization).await,
        "list_schemas" => tool_list_schemas(args, state, authorization).await,
        "list_tables" => tool_list_tables(args, state, authorization).await,
        "describe_table" => tool_describe_table(args, state, authorization).await,
        "describe_schema" => tool_describe_schema(args, state, authorization).await,
        "list_indexes" => tool_list_indexes(args, state, authorization).await,
        "list_foreign_keys" => tool_list_foreign_keys(args, state, authorization).await,
        "count_rows" => tool_count_rows(args, state, authorization).await,

        // Query
        "run_query" => tool_run_query(args, state, authorization).await,
        "mongo_query" => tool_mongo_query(args, state, authorization).await,
        "mongo_count" => tool_mongo_count(args, state, authorization).await,

        // Safe SQL Mutations
        "insert_row" => tool_insert_row(args, state, authorization).await,
        "update_row" => tool_update_row(args, state, authorization).await,
        "delete_row" => tool_delete_row(args, state, authorization).await,
        "apply_batch_edits" => tool_apply_batch_edits(args, state, authorization).await,

        // MongoDB Mutations & Aggregations
        "mongo_insert_document" => tool_mongo_insert_document(args, state, authorization).await,
        "mongo_update_documents" => tool_mongo_update_documents(args, state, authorization).await,
        "mongo_delete_documents" => tool_mongo_delete_documents(args, state, authorization).await,
        "mongo_replace_document" => tool_mongo_replace_document(args, state, authorization).await,
        "mongo_aggregate" => tool_mongo_aggregate(args, state, authorization).await,

        // Database Session & Redis
        "set_database" => tool_set_database(args, state, authorization).await,
        "redis_command" => tool_redis_command(args, state, authorization).await,

        // Query Performance & Plan
        "explain_query" => tool_explain_query(args, state, authorization).await,

        // EasyDatabase Checkpoint, Saved Queries & Schema Diff
        "create_checkpoint" => tool_create_checkpoint(args, state, authorization).await,
        "list_checkpoints" => tool_list_checkpoints(args, state).await,
        "list_saved_queries" => tool_list_saved_queries().await,
        "compare_schemas" => tool_compare_schemas(args, state, authorization).await,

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

fn extract_namespace(args: &Value) -> Option<String> {
    args.get("namespace")
        .or_else(|| args.get("schema"))
        .or_else(|| args.get("database"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
#[path = "tools_tests.rs"]
mod tests;

#[cfg(test)]
#[allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::field_reassign_with_default
)]
#[path = "tools_access_tests.rs"]
mod access_tests;
