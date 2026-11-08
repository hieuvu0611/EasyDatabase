use serde_json::{json, Value};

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
                    "conn_id":    { "type": "string", "description": "Connection ID" },
                    "table":      { "type": "string", "description": "Target table name" },
                    "namespace":  { "type": "string", "description": "Optional schema (PostgreSQL) or database (MySQL/MongoDB)" },
                    "pk_column":  { "type": "string", "description": "Primary key column name (for single-column primary keys)" },
                    "pk_value":   { "description": "Primary key value of the row to update (for single-column primary keys)" },
                    "pk_columns": { "type": "array", "items": { "type": "string" }, "description": "Composite primary key column names in order (optional alternative to pk_column)" },
                    "pk_values":  { "type": "array", "description": "Composite primary key values matching pk_columns (optional alternative to pk_value)" },
                    "values":     { "type": "object", "description": "Key-value object of columns to update" }
                },
                "required": ["conn_id", "table", "values"]
            }
        },
        {
            "name": "delete_row",
            "description": "Safely delete a single row by Primary Key in a SQL table. \
                            Requires MCP read-only mode to be disabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conn_id":    { "type": "string", "description": "Connection ID" },
                    "table":      { "type": "string", "description": "Target table name" },
                    "namespace":  { "type": "string", "description": "Optional schema (PostgreSQL) or database (MySQL/MongoDB)" },
                    "pk_column":  { "type": "string", "description": "Primary key column name (for single-column primary keys)" },
                    "pk_value":   { "description": "Primary key value of the row to delete (for single-column primary keys)" },
                    "pk_columns": { "type": "array", "items": { "type": "string" }, "description": "Composite primary key column names in order (optional alternative to pk_column)" },
                    "pk_values":  { "type": "array", "description": "Composite primary key values matching pk_columns (optional alternative to pk_value)" }
                },
                "required": ["conn_id", "table"]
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
                    "namespace": { "type": "string", "description": "Optional schema (PostgreSQL) or database (MySQL/MongoDB)" },
                    "inserts":   { "type": "array", "description": "Array of { table, values } objects" },
                    "updates":   { "type": "array", "description": "Array of { table, pk_column?, pk_value?, pk_columns?, pk_values?, values } objects" },
                    "deletes":   { "type": "array", "description": "Array of { table, pk_column?, pk_value?, pk_columns?, pk_values? } objects" }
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
                    "replacement": { "type": "object", "description": "New document content" },
                    "upsert":      { "type": "boolean", "description": "Insert if no document matches" }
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
