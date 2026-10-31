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

// ── Tool definitions (returned to MCP client on tools/list) ──────────────────

pub fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_connections",
            "description": "List active database connections open in easydatabase (filtered by MCP protected list if enabled).",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "connect_saved",
            "description": "Connect to an existing saved database connection by ID or Name. Requires the connection to be permitted in the MCP protected list.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id": { "type": "string", "description": "Connection ID or Name saved in EasyDatabase" }
                },
                "required": ["conn_id"]
            }
        },
        {
            "name": "create_connection",
            "description": "Create and open a new database connection session directly. Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "config": {
                        "type": "object",
                        "description": "Connection configuration object with db_type ('postgres'|'mysql'|'mongodb'|'redis'), host, port, database, username, password, or connection_string"
                    }
                },
                "required": ["config"]
            }
        },
        {
            "name": "disconnect_connection",
            "description": "Disconnect and close an active database session.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id": { "type": "string", "description": "Connection ID to disconnect" }
                },
                "required": ["conn_id"]
            }
        },
        {
            "name": "list_databases",
            "description": "List all databases accessible via this connection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id": { "type": "string", "description": "Connection ID" }
                },
                "required": ["conn_id"]
            }
        },
        {
            "name": "list_schemas",
            "description": "List all schemas in a database connection (PostgreSQL/MySQL).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "namespace": { "type": "string", "description": "Optional schema/database namespace override" }
                },
                "required": ["conn_id"]
            }
        },
        {
            "name": "list_tables",
            "description": "List all tables or collections in the current or specified database/schema.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID from list_connections" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL), database (MongoDB), or DB index (Redis)" }
                },
                "required": ["conn_id"]
            }
        },
        {
            "name": "describe_table",
            "description": "Get column names, types, nullable flags, and primary key info for a single table.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "table":     { "type": "string", "description": "Table or collection name" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL), database (MongoDB), or DB index (Redis)" }
                },
                "required": ["conn_id", "table"]
            }
        },
        {
            "name": "describe_schema",
            "description": "Get all tables and their columns in a single call (fast full-database context for LLM).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL), database (MongoDB), or DB index (Redis)" }
                },
                "required": ["conn_id"]
            }
        },
        {
            "name": "list_indexes",
            "description": "List all indexes defined on a table.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "table":     { "type": "string", "description": "Table name" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL) or database (MongoDB)" }
                },
                "required": ["conn_id", "table"]
            }
        },
        {
            "name": "list_foreign_keys",
            "description": "List all foreign keys defined on a table (useful for understanding table relationships).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "table":     { "type": "string", "description": "Table name" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL)" }
                },
                "required": ["conn_id", "table"]
            }
        },
        {
            "name": "count_rows",
            "description": "Get the total row count of a table or collection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "table":     { "type": "string", "description": "Table or collection name" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL), database (MongoDB), or DB index (Redis)" }
                },
                "required": ["conn_id", "table"]
            }
        },
        {
            "name": "run_query",
            "description": "Execute a SQL query and return results as JSON: \
                            { columns: string[], rows: any[][] } where each row is an array \
                            aligned with `columns`. Write queries require MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "sql":       { "type": "string", "description": "SQL query to execute" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL), database (MongoDB), or DB index (Redis)" }
                },
                "required": ["conn_id", "sql"]
            }
        },
        {
            "name": "mongo_query",
            "description": "Query documents from a MongoDB collection using native JSON filter, projection, and sort.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":         { "type": "string", "description": "Connection ID" },
                    "collection":      { "type": "string", "description": "MongoDB collection name" },
                    "namespace":       { "type": "string", "description": "Optional MongoDB database name" },
                    "filter_json":     { "type": "string", "description": "JSON filter query, e.g. '{\"status\": \"active\"}'" },
                    "projection_json": { "type": "string", "description": "Optional JSON projection, e.g. '{\"name\": 1, \"email\": 1}'" },
                    "sort_json":       { "type": "string", "description": "Optional JSON sort, e.g. '{\"created_at\": -1}'" },
                    "limit":           { "type": "integer", "description": "Max documents to return (max 200)" },
                    "skip":            { "type": "integer", "description": "Number of documents to skip" }
                },
                "required": ["conn_id", "collection"]
            }
        },
        {
            "name": "mongo_count",
            "description": "Count documents in a MongoDB collection matching an optional JSON filter.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":     { "type": "string", "description": "Connection ID" },
                    "collection":  { "type": "string", "description": "MongoDB collection name" },
                    "namespace":   { "type": "string", "description": "Optional MongoDB database name" },
                    "filter_json": { "type": "string", "description": "Optional JSON filter query" }
                },
                "required": ["conn_id", "collection"]
            }
        },
        {
            "name": "insert_row",
            "description": "Insert a single row into a SQL table with structured key-value column mapping. \
                            Requires MCP read-only mode to be disabled in Settings.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "table":     { "type": "string", "description": "Target table name" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL) or database (MongoDB)" },
                    "values":    { "type": "object", "description": "Key-value object mapping column names to values" }
                },
                "required": ["conn_id", "table", "values"]
            }
        },
        {
            "name": "update_row",
            "description": "Safely update a single row by Primary Key in a SQL table. \
                            Prevents accidental whole-table wipes. Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "table":     { "type": "string", "description": "Target table name" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL) or database (MongoDB)" },
                    "pk_column": { "type": "string", "description": "Primary key column name" },
                    "pk_value":  { "description": "Primary key value of the row to update" },
                    "values":    { "type": "object", "description": "Key-value object of columns to update" }
                },
                "required": ["conn_id", "table", "pk_column", "pk_value", "values"]
            }
        },
        {
            "name": "delete_row",
            "description": "Safely delete a single row by Primary Key in a SQL table. \
                            Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "table":     { "type": "string", "description": "Target table name" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL) or database (MongoDB)" },
                    "pk_column": { "type": "string", "description": "Primary key column name" },
                    "pk_value":  { "description": "Primary key value of the row to delete" }
                },
                "required": ["conn_id", "table", "pk_column", "pk_value"]
            }
        },
        {
            "name": "apply_batch_edits",
            "description": "Apply multiple insert, update, and delete operations atomically in a single transaction. \
                            Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "table":     { "type": "string", "description": "Target table name" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL) or database (MongoDB)" },
                    "inserts":   { "type": "array", "description": "Array of { table, values } objects" },
                    "updates":   { "type": "array", "description": "Array of { table, pk_column, pk_value, values } objects" },
                    "deletes":   { "type": "array", "description": "Array of { table, pk_column, pk_value } objects" }
                },
                "required": ["conn_id", "table"]
            }
        },
        {
            "name": "mongo_insert_document",
            "description": "Insert a document into a MongoDB collection. Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":    { "type": "string", "description": "Connection ID" },
                    "collection": { "type": "string", "description": "Collection name" },
                    "namespace":  { "type": "string", "description": "Optional MongoDB database name" },
                    "document":   { "type": "object", "description": "JSON document to insert" }
                },
                "required": ["conn_id", "collection", "document"]
            }
        },
        {
            "name": "mongo_update_documents",
            "description": "Update documents in a MongoDB collection matching a filter. Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":    { "type": "string", "description": "Connection ID" },
                    "collection": { "type": "string", "description": "Collection name" },
                    "namespace":  { "type": "string", "description": "Optional MongoDB database name" },
                    "filter":     { "type": "object", "description": "MongoDB filter JSON object" },
                    "update":     { "type": "object", "description": "MongoDB update operator JSON object, e.g. {\"$set\": {...}}" },
                    "upsert":     { "type": "boolean", "description": "Insert if no documents match" }
                },
                "required": ["conn_id", "collection", "filter", "update"]
            }
        },
        {
            "name": "mongo_delete_documents",
            "description": "Delete documents in a MongoDB collection matching a filter. Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":    { "type": "string", "description": "Connection ID" },
                    "collection": { "type": "string", "description": "Collection name" },
                    "namespace":  { "type": "string", "description": "Optional MongoDB database name" },
                    "filter":     { "type": "object", "description": "MongoDB filter JSON object to match documents for deletion" }
                },
                "required": ["conn_id", "collection", "filter"]
            }
        },
        {
            "name": "mongo_aggregate",
            "description": "Execute an aggregation pipeline on a MongoDB collection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":       { "type": "string", "description": "Connection ID" },
                    "collection":    { "type": "string", "description": "Collection name" },
                    "namespace":     { "type": "string", "description": "Optional MongoDB database name" },
                    "pipeline_json": { "type": "string", "description": "JSON array of aggregation pipeline stages, e.g. '[{\"$match\": {\"status\": \"active\"}}, {\"$group\": {\"_id\": \"$category\", \"count\": {\"$sum\": 1}}}]'" }
                },
                "required": ["conn_id", "collection", "pipeline_json"]
            }
        },
        {
            "name": "mongo_replace_document",
            "description": "Replace a single document in a MongoDB collection. Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":     { "type": "string", "description": "Connection ID" },
                    "collection":  { "type": "string", "description": "Collection name" },
                    "namespace":   { "type": "string", "description": "Optional MongoDB database name" },
                    "filter":      { "type": "object", "description": "Filter to identify the document to replace" },
                    "replacement": { "type": "object", "description": "New document content" }
                },
                "required": ["conn_id", "collection", "filter", "replacement"]
            }
        },
        {
            "name": "set_database",
            "description": "Switch the active database for a connection session (MongoDB database name or Redis DB index 0-15).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":  { "type": "string", "description": "Connection ID" },
                    "database": { "type": "string", "description": "Database name (MongoDB) or DB index 0-15 (Redis)" }
                },
                "required": ["conn_id", "database"]
            }
        },
        {
            "name": "redis_command",
            "description": "Execute a Redis command (e.g. 'GET key', 'SET key val', 'HGETALL key', 'SCAN 0 COUNT 100'). Read-only commands work in read-only mode.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "command":   { "type": "string", "description": "Native Redis command string" },
                    "namespace": { "type": "string", "description": "Optional Redis DB index (0-15)" }
                },
                "required": ["conn_id", "command"]
            }
        },
        {
            "name": "explain_query",
            "description": "Get execution plan for a SQL query (PostgreSQL/MySQL: EXPLAIN) to inspect performance and indexing.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "sql":       { "type": "string", "description": "SQL query to explain" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL)" },
                    "analyze":   { "type": "boolean", "description": "If true and write permissions allowed, run EXPLAIN ANALYZE (executes the query)" }
                },
                "required": ["conn_id", "sql"]
            }
        },
        {
            "name": "create_checkpoint",
            "description": "Create a database backup checkpoint (snapshot) to easily restore before making risky mutations.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":   { "type": "string", "description": "Connection ID" },
                    "name":      { "type": "string", "description": "Checkpoint name/label" },
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL) or database (MongoDB)" },
                    "note":      { "type": "string", "description": "Optional note describing why this checkpoint was created" }
                },
                "required": ["conn_id", "name"]
            }
        },
        {
            "name": "list_checkpoints",
            "description": "List existing backup checkpoints for a database connection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id": { "type": "string", "description": "Connection ID" }
                },
                "required": ["conn_id"]
            }
        },
        {
            "name": "list_saved_queries",
            "description": "List all saved queries bookmarked in EasyDatabase.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "compare_schemas",
            "description": "Compare schema structure between two active database connections of the same engine type and get diff result.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "source_conn_id": { "type": "string", "description": "Source connection ID" },
                    "target_conn_id": { "type": "string", "description": "Target connection ID" }
                },
                "required": ["source_conn_id", "target_conn_id"]
            }
        }
    ])
}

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
            let engine = state.db_type(conn_id).map_err(|e| e.0)?;
            Ok(
                (name == "explain_query" && args["analyze"].as_bool().unwrap_or(false))
                    || !crate::drivers::is_read_only_query(&engine, sql),
            )
        }
        "redis_command" => Ok(args["command"]
            .as_str()
            .is_some_and(|command| !crate::drivers::is_read_only_query("redis", command))),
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
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let listing = driver
        .list_table_listing_in(namespace.as_deref())
        .await
        .map_err(|e| e.0)?;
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
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let schema = driver
        .describe_schema_in(namespace.as_deref())
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&schema).unwrap_or_default())
}

async fn tool_list_indexes(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_schema_permission(conn_id).await?;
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
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let fks = driver
        .list_foreign_keys_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&fks).unwrap_or_default())
}

async fn tool_count_rows(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    check_query_permission(conn_id).await?;
    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let count = driver
        .count_rows_in(namespace.as_deref(), table)
        .await
        .map_err(|e| e.0)?;
    Ok(json!({ "table": table, "row_count": count }).to_string())
}

// ── Query implementations ─────────────────────────────────────────────────────

async fn tool_run_query(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let sql = args["sql"].as_str().ok_or("Missing sql")?;
    let namespace = extract_namespace(&args);

    ensure_connection_mcp_allowed(conn_id).await?;

    let db_type = state.db_type(conn_id).map_err(|e| e.0)?;
    let is_read = crate::drivers::is_read_only_query(&db_type, sql);

    if is_read {
        check_query_permission(conn_id).await?;
    } else {
        ensure_approved(approved_driver)?;
        check_write_permission(state, conn_id).await?;
        let settings = crate::commands::settings::load_settings_internal()
            .await
            .map_err(|e| e.0)?;
        if !settings.mcp_allow_raw_execute {
            return Err("Raw non-read-only execution is disabled in EasyDatabase Settings > MCP Server. \
                 Enable 'Raw SQL Execution' in Settings or use safe structured mutation tools (insert_row, update_row, delete_row)."
                .to_string());
        }
    }

    let driver = request_driver(state, conn_id, approved_driver)?;
    let query = execute_classified_query(driver.as_ref(), namespace.as_deref(), sql, is_read);
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, query)
        .await
        .map_err(|_| format!("Query timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_mongo_query(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    check_query_permission(conn_id).await?;

    let filter_json = args
        .get("filter_json")
        .and_then(|v| v.as_str())
        .unwrap_or("{}");
    let project_json = args.get("projection_json").and_then(|v| v.as_str());
    let sort_json = args.get("sort_json").and_then(|v| v.as_str());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_i64())
        .unwrap_or(MCP_MAX_ROWS as i64)
        .min(MCP_MAX_ROWS as i64);
    let skip = args.get("skip").and_then(|v| v.as_u64()).unwrap_or(0);

    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let result = tokio::time::timeout(
        MCP_QUERY_TIMEOUT,
        driver.query_collection_in(
            namespace.as_deref(),
            collection,
            filter_json,
            project_json,
            sort_json,
            None,
            true,
            limit,
            skip,
        ),
    )
    .await
    .map_err(|_| format!("Query timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
    .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_mongo_count(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    check_query_permission(conn_id).await?;

    let filter_json = args
        .get("filter_json")
        .and_then(|v| v.as_str())
        .unwrap_or("{}");

    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    let count = driver
        .count_documents_in(namespace.as_deref(), collection, filter_json)
        .await
        .map_err(|e| e.0)?;
    Ok(json!({ "collection": collection, "document_count": count }).to_string())
}

// ── SQL Mutation implementations ──────────────────────────────────────────────

async fn tool_insert_row(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    let values_obj = args.get("values").ok_or("Missing values object")?;
    let values = serde_json::from_value(values_obj.clone())
        .map_err(|e| format!("Invalid values object: {e}"))?;

    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;
    let driver = request_driver(state, conn_id, approved_driver)?;

    let input = InsertRowInput {
        table: table.to_string(),
        namespace,
        values,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.insert_row(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_update_row(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    let pk_column = args["pk_column"].as_str().ok_or("Missing pk_column")?;
    let pk_value = args.get("pk_value").cloned().ok_or("Missing pk_value")?;
    let values_obj = args.get("values").ok_or("Missing values object")?;
    let values = serde_json::from_value(values_obj.clone())
        .map_err(|e| format!("Invalid values object: {e}"))?;

    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;
    let driver = request_driver(state, conn_id, approved_driver)?;

    let input = UpdateRowInput {
        table: table.to_string(),
        namespace,
        pk_column: pk_column.to_string(),
        pk_value,
        values,
        expected: serde_json::Map::new(),
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.update_row(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_delete_row(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);
    let pk_column = args["pk_column"].as_str().ok_or("Missing pk_column")?;
    let pk_value = args.get("pk_value").cloned().ok_or("Missing pk_value")?;

    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;
    let driver = request_driver(state, conn_id, approved_driver)?;

    let input = DeleteRowInput {
        table: table.to_string(),
        namespace,
        pk_column: pk_column.to_string(),
        pk_value,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.delete_row(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_apply_batch_edits(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let table = args["table"].as_str().ok_or("Missing table")?;
    let namespace = extract_namespace(&args);

    let updates: Vec<UpdateRowInput> = args
        .get("updates")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid updates array: {e}"))?
        .unwrap_or_default();
    let inserts: Vec<InsertRowInput> = args
        .get("inserts")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid inserts array: {e}"))?
        .unwrap_or_default();
    let deletes: Vec<DeleteRowInput> = args
        .get("deletes")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid deletes array: {e}"))?
        .unwrap_or_default();

    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;
    let driver = request_driver(state, conn_id, approved_driver)?;

    let input = BatchEditInput {
        table: table.to_string(),
        namespace,
        updates,
        inserts,
        deletes,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.apply_batch_edits(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

// ── MongoDB Mutation implementations ─────────────────────────────────────────

async fn tool_mongo_insert_document(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let doc_obj = args.get("document").ok_or("Missing document object")?;
    let document = serde_json::from_value(doc_obj.clone())
        .map_err(|e| format!("Invalid document object: {e}"))?;

    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;
    let driver = request_driver(state, conn_id, approved_driver)?;

    let input = InsertDocumentInput {
        collection: collection.to_string(),
        namespace,
        document,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.insert_document(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_mongo_update_documents(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let filter_obj = args.get("filter").ok_or("Missing filter object")?;
    let update_obj = args.get("update").ok_or("Missing update object")?;
    let filter = serde_json::from_value(filter_obj.clone())
        .map_err(|e| format!("Invalid filter object: {e}"))?;
    let update = serde_json::from_value(update_obj.clone())
        .map_err(|e| format!("Invalid update object: {e}"))?;
    let upsert = args.get("upsert").and_then(|v| v.as_bool());

    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;
    let driver = request_driver(state, conn_id, approved_driver)?;

    let input = UpdateDocumentInput {
        collection: collection.to_string(),
        namespace,
        filter,
        update,
        upsert,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.update_documents(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_mongo_delete_documents(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let filter_obj = args.get("filter").ok_or("Missing filter object")?;
    let filter = serde_json::from_value(filter_obj.clone())
        .map_err(|e| format!("Invalid filter object: {e}"))?;

    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;
    let driver = request_driver(state, conn_id, approved_driver)?;

    let input = DeleteDocumentInput {
        collection: collection.to_string(),
        namespace,
        filter,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.delete_documents(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

fn pipeline_has_write_stage(pipeline_json: &str) -> bool {
    if let Ok(Value::Array(stages)) = serde_json::from_str::<Value>(pipeline_json) {
        for stage in stages {
            if let Value::Object(map) = stage {
                if map.contains_key("$out") || map.contains_key("$merge") {
                    return true;
                }
            }
        }
        false
    } else {
        pipeline_json.contains("$out") || pipeline_json.contains("$merge")
    }
}

async fn tool_mongo_aggregate(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let pipeline_json = args["pipeline_json"]
        .as_str()
        .ok_or("Missing pipeline_json")?;

    ensure_connection_mcp_allowed(conn_id).await?;
    check_query_permission(conn_id).await?;
    if pipeline_has_write_stage(pipeline_json) {
        ensure_approved(approved_driver)?;
        check_write_permission(state, conn_id).await?;
    }

    let driver = request_driver(state, conn_id, approved_driver)?;
    let result = tokio::time::timeout(
        MCP_QUERY_TIMEOUT,
        driver.aggregate_in(namespace.as_deref(), collection, pipeline_json),
    )
    .await
    .map_err(|_| {
        format!(
            "Aggregation timed out after {}s",
            MCP_QUERY_TIMEOUT.as_secs()
        )
    })?
    .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_mongo_replace_document(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let collection = args["collection"].as_str().ok_or("Missing collection")?;
    let namespace = extract_namespace(&args);
    let filter_obj = args.get("filter").ok_or("Missing filter object")?;
    let replacement_obj = args
        .get("replacement")
        .ok_or("Missing replacement object")?;

    let filter = serde_json::from_value(filter_obj.clone())
        .map_err(|e| format!("Invalid filter object: {e}"))?;
    let replacement = serde_json::from_value(replacement_obj.clone())
        .map_err(|e| format!("Invalid replacement object: {e}"))?;
    let upsert = args.get("upsert").and_then(|v| v.as_bool());

    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;
    let driver = request_driver(state, conn_id, approved_driver)?;

    let input = ReplaceDocumentInput {
        collection: collection.to_string(),
        namespace,
        filter,
        replacement,
        upsert,
    };
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, driver.replace_document(input))
        .await
        .map_err(|_| format!("Operation timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_set_database(args: Value, state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let database = args["database"].as_str().ok_or("Missing database")?;

    ensure_connection_mcp_allowed(conn_id).await?;
    check_query_permission(conn_id).await?;

    let driver = state.driver(conn_id).map_err(|e| e.0)?;
    driver.set_database(database).await.map_err(|e| e.0)?;

    Ok(json!({
        "conn_id": conn_id,
        "active_database": database,
        "status": "switched"
    })
    .to_string())
}

async fn tool_redis_command(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let command = args["command"].as_str().ok_or("Missing command")?;
    let namespace = extract_namespace(&args);

    ensure_connection_mcp_allowed(conn_id).await?;

    let is_read = crate::drivers::is_read_only_query("redis", command);
    if is_read {
        check_query_permission(conn_id).await?;
    } else {
        ensure_approved(approved_driver)?;
        check_write_permission(state, conn_id).await?;
        let settings = crate::commands::settings::load_settings_internal()
            .await
            .map_err(|e| e.0)?;
        if !settings.mcp_allow_raw_execute {
            return Err("Mutating Redis commands are disabled in EasyDatabase Settings > MCP Server. Enable 'Raw SQL Execution' in Settings to allow write commands.".to_string());
        }
    }

    let driver = request_driver(state, conn_id, approved_driver)?;
    let query = execute_classified_query(driver.as_ref(), namespace.as_deref(), command, is_read);
    let result = tokio::time::timeout(MCP_QUERY_TIMEOUT, query)
        .await
        .map_err(|_| format!("Command timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
        .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_explain_query(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let sql = args["sql"].as_str().ok_or("Missing sql")?;
    let namespace = extract_namespace(&args);
    let analyze = args
        .get("analyze")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    ensure_connection_mcp_allowed(conn_id).await?;
    check_query_permission(conn_id).await?;

    let db_type = state.db_type(conn_id).unwrap_or_else(|_| "sql".to_string());
    let driver = request_driver(state, conn_id, approved_driver)?;
    let plan = crate::agent_actions::explain::plan_explain(driver.as_ref(), &db_type, sql, analyze)
        .map_err(|e| e.0)?;
    if plan.requires_write_permission() {
        ensure_approved(approved_driver)?;
        check_write_permission(state, conn_id).await?;
    }

    let result = tokio::time::timeout(
        MCP_QUERY_TIMEOUT,
        execute_classified_query(
            driver.as_ref(),
            namespace.as_deref(),
            &plan.explain_sql,
            !plan.requires_write_permission(),
        ),
    )
    .await
    .map_err(|_| format!("Query timed out after {}s", MCP_QUERY_TIMEOUT.as_secs()))?
    .map_err(|e| e.0)?;

    render_query_result(&result, MCP_MAX_ROWS)
}

async fn tool_create_checkpoint(
    args: Value,
    state: &AppState,
    approved_driver: Option<&std::sync::Arc<dyn crate::drivers::Driver>>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    let name = args["name"].as_str().ok_or("Missing name")?;
    let note = args.get("note").and_then(|v| v.as_str()).unwrap_or("");
    let namespace = extract_namespace(&args);

    ensure_connection_mcp_allowed(conn_id).await?;
    ensure_approved(approved_driver)?;
    check_write_permission(state, conn_id).await?;

    let root = crate::checkpoint::store::CheckpointStore::default_root().map_err(|e| e.0)?;
    let data_dir = root.join("data");
    std::fs::create_dir_all(&data_dir)
        .map_err(|e| format!("Failed to create checkpoint directory: {e}"))?;

    let timestamp = chrono::Utc::now().format("%Y%m%d_%H%M%S");
    let safe_conn = conn_id.replace(|c: char| !c.is_alphanumeric(), "_");
    let filename = format!("{}_{}.dump", safe_conn, timestamp);
    let file_path = data_dir.join(filename);

    let driver = request_driver(state, conn_id, approved_driver)?;
    crate::backup_file::write_backup(driver.as_ref(), namespace.as_deref(), &file_path)
        .await
        .map_err(|e| e.0)?;

    let store = crate::checkpoint::store::CheckpointStore::new(root);
    let engine = state.db_type(conn_id).unwrap_or_else(|_| "sql".to_string());
    let manifest_namespace = namespace
        .or_else(|| driver.current_namespace())
        .unwrap_or_else(|| "default".to_string());
    let manifest = crate::checkpoint::CheckpointManifest {
        id: uuid::Uuid::new_v4().to_string(),
        engine,
        namespace: manifest_namespace,
        name: name.to_string(),
        note: note.to_string(),
        file_path: file_path.to_string_lossy().to_string(),
        created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        remote_key: None,
        remote_bucket: None,
        linked: false,
        connection_id: conn_id.to_string(),
    };

    let saved = store.add(manifest).map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&saved).unwrap_or_default())
}

async fn tool_list_checkpoints(args: Value, _state: &AppState) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    ensure_connection_mcp_allowed(conn_id).await?;
    check_schema_permission(conn_id).await?;

    let entries = crate::commands::checkpoint::list_checkpoints(conn_id.to_string(), None)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&entries).unwrap_or_default())
}

async fn tool_list_saved_queries() -> Result<String, String> {
    let queries = crate::commands::saved_queries::list_saved_queries()
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&queries).unwrap_or_default())
}

async fn tool_compare_schemas(args: Value, state: &AppState) -> Result<String, String> {
    let source_id = args["source_conn_id"]
        .as_str()
        .ok_or("Missing source_conn_id")?;
    let target_id = args["target_conn_id"]
        .as_str()
        .ok_or("Missing target_conn_id")?;

    ensure_connection_mcp_allowed(source_id).await?;
    ensure_connection_mcp_allowed(target_id).await?;
    check_schema_permission(source_id).await?;
    check_schema_permission(target_id).await?;

    let source = state.driver(source_id).map_err(|e| e.0)?;
    let target = state.driver(target_id).map_err(|e| e.0)?;

    let source_engine = state.db_type(source_id).map_err(|e| e.0)?;
    let target_engine = state.db_type(target_id).map_err(|e| e.0)?;

    if source_engine != target_engine {
        return Err(format!(
            "Cannot compare schemas of different engine types: {source_engine} vs {target_engine}"
        ));
    }

    let source_schema = source.describe_schema().await.map_err(|e| e.0)?;
    let target_schema = target.describe_schema().await.map_err(|e| e.0)?;

    let diff = crate::compare::schema::compare_schemas(
        source_schema,
        target_schema,
        source_engine,
        target_engine,
    );

    let ddl = crate::compare::schema::generate_schema_ddl(
        &diff,
        &crate::model::SchemaSyncOptions::default(),
    );

    Ok(json!({
        "differences": diff,
        "sync_ddl": ddl,
    })
    .to_string())
}

// ── Shared Result Renderer ───────────────────────────────────────────────────

/// Compact JSON for MCP clients; rows beyond `max_rows` are dropped and flagged.
fn render_query_result(result: &QueryResult, max_rows: usize) -> Result<String, String> {
    let total = result.rows.len();
    let shown = &result.rows[..total.min(max_rows)];
    let body = json!({
        "columns": result.columns,
        "rows": shown,
        "rows_affected": result.rows_affected,
        "row_count": total,
        "truncated": total > max_rows,
    });
    serde_json::to_string(&body).map_err(|e| format!("Failed to serialize query result: {e}"))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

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
        assert!(validate_write_settings(&settings, false).is_err());
        settings.mcp_allow_mutation = true;
        assert!(validate_write_settings(&settings, true).is_err());
        assert!(validate_write_settings(&settings, false).is_ok());
        assert!(ensure_approved(None).is_err());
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
            .contains("requires approval"));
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
                mutation_requires_approval(name, &json!({"conn_id":"c"}), &state).unwrap(),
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
                mutation_requires_approval(name, &args, &state).unwrap(),
                expected,
                "{name}: {args}"
            );
        }
        let approved = state.driver("c").unwrap();
        assert!(validate_approval_target(approved.as_ref()).is_ok());
        assert!(request_driver(&state, "c", Some(&approved)).is_ok());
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
        assert!(request_driver(&state, "c", Some(&approved)).is_err());
    }

    #[tokio::test]
    async fn mysql_writes_are_rejected_until_the_driver_can_bind_the_database() {
        let driver = crate::drivers::mysql::MysqlDriver {
            pool: sqlx::MySqlPool::connect_lazy("mysql://u@localhost/db").unwrap(),
        };
        assert!(validate_approval_target(&driver)
            .unwrap_err()
            .contains("cannot be bound safely"));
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
}
