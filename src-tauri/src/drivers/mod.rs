pub(crate) mod catalog;
pub mod export_stream;
pub mod mongo;
pub(crate) mod mongo_batch;
#[cfg(test)]
mod mongo_batch_live_tests;
pub(crate) mod mongo_bson;
pub(crate) mod mongo_utils;
pub mod mysql;
pub mod postgres;
pub(crate) mod postgres_backup;
pub mod redis;
#[cfg(test)]
mod restore_live_tests;
pub(crate) mod row_identity;
#[cfg(test)]
mod schema_safety_tests;
pub(crate) mod sql_render;

use async_trait::async_trait;
use std::sync::Arc;

use crate::db;
use crate::drivers::export_stream::ChunkSender;
use crate::error::AppError;
use crate::model::{
    BatchEditInput, CatalogEntry, ColumnInfo, ConnectionConfig, DeleteDocumentInput,
    DeleteRowInput, ForeignKeyInfo, IndexInfo, InsertDocumentInput, InsertRowInput, QueryResult,
    RefactorPreview, ReplaceDocumentInput, SchemaInfo, TableInfo, TableListing, TableSchemaInfo,
    UpdateDocumentInput, UpdateRowInput,
};

#[async_trait]
pub trait Driver: Send + Sync {
    async fn ping(&self) -> Result<(), AppError>;
    async fn list_databases(&self) -> Result<Vec<String>, AppError>;
    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError>;
    async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError>;
    /// Every table/view/collection with column names, across all namespaces,
    /// for global search. Stateless: must not depend on or change the current
    /// schema/database. Default: engines without a schema catalog (Redis) return none.
    async fn list_catalog(&self) -> Result<Vec<CatalogEntry>, AppError> {
        Ok(Vec::new())
    }
    async fn describe_table(&self, table: &str) -> Result<Vec<ColumnInfo>, AppError>;
    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError>;
    async fn get_refactor_preview(
        &self,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError>;
    async fn list_indexes(&self, table: &str) -> Result<Vec<IndexInfo>, AppError>;
    async fn list_foreign_keys(&self, _table: &str) -> Result<Vec<ForeignKeyInfo>, AppError> {
        // Default: not supported (MongoDB)
        Err(AppError::new(
            "list_foreign_keys is not supported for this engine",
        ))
    }
    /// Fetch all foreign keys across all tables in the active schema/database in a single query.
    async fn list_all_foreign_keys(
        &self,
    ) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
        Ok(std::collections::HashMap::new())
    }
    /// Total rows (SQL) / documents (Mongo) in a table or collection.
    async fn count_rows(&self, table: &str) -> Result<u64, AppError>;
    async fn run_query(&self, sql: &str) -> Result<QueryResult, AppError>;
    /// Whether this driver offers a stop action for console execution.
    fn supports_query_cancellation(&self, _sql: &str, _read_only: bool) -> bool {
        false
    }
    /// Cooperative drivers wait for the current statement before stopping.
    fn query_cancellation_is_cooperative(&self) -> bool {
        false
    }
    async fn run_cancellable_query_in(
        &self,
        _namespace: Option<&str>,
        _sql: &str,
        _read_only: bool,
        _cancel: tokio::sync::watch::Receiver<bool>,
        _report_error: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<QueryResult, AppError> {
        Err(AppError::new(
            "Query cancellation is not supported by this driver",
        ))
    }
    /// Execute schema changes with engine-specific atomicity and error reporting.
    async fn execute_schema_script_in(
        &self,
        _namespace: Option<&str>,
        _sql: &str,
    ) -> Result<(), AppError> {
        Err(AppError::new(
            "Schema scripts are not supported for this engine",
        ))
    }
    /// Runs a statement that the caller has already classified as read-only.
    /// SQL engines override this to run inside a read-only transaction that is
    /// rolled back, so a read tool cannot persist changes even if a function writes.
    async fn run_read_only_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_query(sql).await
    }

    /// Fetch up to `limit` rows/documents/entries of `table` ordered by `pk_cols` for
    /// data comparison. SQL tables with missing or inaccessible metadata are rejected.
    async fn fetch_table_for_compare(
        &self,
        table: &str,
        pk_cols: &[String],
        limit: usize,
    ) -> Result<QueryResult, AppError> {
        let cols = self.describe_table(table).await?;
        if cols.is_empty() {
            return Err(AppError::new(format!(
                "Cannot compare table '{table}': table metadata is unavailable; the table may not exist or may be inaccessible"
            )));
        }
        let renderer = self
            .sql_renderer()
            .ok_or_else(|| AppError::new("Data comparison is not supported for this engine"))?;
        let safe_table = if table.contains('.') {
            table
                .split('.')
                .map(|part| renderer.quote_ident(part))
                .collect::<Vec<_>>()
                .join(".")
        } else {
            renderer.quote_ident(table)
        };
        let order_by = pk_cols
            .iter()
            .map(|col| renderer.quote_ident(col))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!("SELECT * FROM {safe_table} ORDER BY {order_by} LIMIT {limit}");
        self.run_query(&sql).await
    }
    /// MongoDB only: switch the browsed database. Default: unsupported.
    async fn set_database(&self, _db: &str) -> Result<(), AppError> {
        Err(AppError::new(
            "set_database is not supported for this engine",
        ))
    }

    /// Insert a new row into a table. Default: unsupported.
    async fn insert_row(&self, _input: InsertRowInput) -> Result<QueryResult, AppError> {
        Err(AppError::new("insert_row is not supported for this engine"))
    }

    /// Update an existing row by primary key. Default: unsupported.
    async fn update_row(&self, _input: UpdateRowInput) -> Result<QueryResult, AppError> {
        Err(AppError::new("update_row is not supported for this engine"))
    }

    /// Delete a row by primary key. Default: unsupported.
    async fn delete_row(&self, _input: DeleteRowInput) -> Result<QueryResult, AppError> {
        Err(AppError::new("delete_row is not supported for this engine"))
    }

    /// Apply multiple edits atomically in a transaction. Default: unsupported.
    async fn apply_batch_edits(&self, _input: BatchEditInput) -> Result<QueryResult, AppError> {
        Err(AppError::new(
            "apply_batch_edits is not supported for this engine",
        ))
    }

    /// Insert a document into a collection (MongoDB only). Default: unsupported.
    async fn insert_document(&self, _input: InsertDocumentInput) -> Result<QueryResult, AppError> {
        Err(AppError::new(
            "insert_document is not supported for this engine",
        ))
    }

    /// Update documents in a collection (MongoDB only). Default: unsupported.
    async fn update_documents(&self, _input: UpdateDocumentInput) -> Result<QueryResult, AppError> {
        Err(AppError::new(
            "update_documents is not supported for this engine",
        ))
    }

    /// Delete documents from a collection (MongoDB only). Default: unsupported.
    async fn delete_documents(&self, _input: DeleteDocumentInput) -> Result<QueryResult, AppError> {
        Err(AppError::new(
            "delete_documents is not supported for this engine",
        ))
    }

    /// Replace a document in a collection (MongoDB only). Default: unsupported.
    async fn replace_document(
        &self,
        _input: ReplaceDocumentInput,
    ) -> Result<QueryResult, AppError> {
        Err(AppError::new(
            "replace_document is not supported for this engine",
        ))
    }

    /// Query a MongoDB collection with optional filter, projection, sort, limit, skip. Default: unsupported.
    #[allow(clippy::too_many_arguments)]
    async fn query_collection(
        &self,
        _collection: &str,
        _filter_json: &str,
        _project_json: Option<&str>,
        _sort_json: Option<&str>,
        _sort_field: Option<&str>,
        _sort_asc: bool,
        _limit: i64,
        _skip: u64,
    ) -> Result<QueryResult, AppError> {
        Err(AppError::new(
            "query_collection is not supported for this engine",
        ))
    }

    /// Count documents matching a filter (MongoDB only). Default: unsupported.
    async fn count_documents(&self, _table: &str, _filter_json: &str) -> Result<u64, AppError> {
        Err(AppError::new(
            "count_documents is not supported for this engine",
        ))
    }

    /// Run an aggregation pipeline on a MongoDB collection. Default: unsupported.
    async fn aggregate(
        &self,
        _collection: &str,
        _pipeline_json: &str,
    ) -> Result<QueryResult, AppError> {
        Err(AppError::new("aggregate is not supported for this engine"))
    }

    /// Bulk insert data into a table.
    async fn bulk_insert(
        &self,
        _table: &str,
        _columns: &[String],
        _rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        Err(AppError::new(
            "bulk_insert is not supported for this engine",
        ))
    }

    /// Stream every row of `table` to `tx` in batches of up to `batch_size`.
    /// `namespace` is the schema (Postgres) or database (MySQL/MongoDB); `None` uses
    /// the connection's current one. Returns the number of rows sent; fails with
    /// `export_stream::RECEIVER_CLOSED` once the receiver is dropped. Default: unsupported.
    async fn stream_table(
        &self,
        _namespace: Option<&str>,
        _table: &str,
        _batch_size: usize,
        _tx: &ChunkSender,
    ) -> Result<u64, AppError> {
        Err(AppError::new("Export is not supported for this engine"))
    }

    /// Renderer for `ExportFormat::Sql`. `None` = the engine has no SQL dialect.
    fn sql_renderer(&self) -> Option<Arc<dyn export_stream::SqlRenderer>> {
        None
    }

    /// The statement that asks the engine for the execution plan of `sql`.
    /// `analyze` runs the statement for real timings; engines override for their syntax.
    fn explain_statement(&self, sql: &str, analyze: bool) -> String {
        if analyze {
            format!("EXPLAIN ANALYZE {sql}")
        } else {
            format!("EXPLAIN {sql}")
        }
    }

    /// Current rows whose `pk_column` is one of `pk_values` (all columns), read-only.
    /// Engines without a SQL dialect (document/key-value stores) do not support it.
    async fn fetch_rows_by_pk(
        &self,
        table: &str,
        pk_column: &str,
        pk_values: &[serde_json::Value],
    ) -> Result<QueryResult, AppError> {
        let renderer = self.sql_renderer().ok_or_else(|| {
            AppError::new("Structured row edits are not supported for this database engine.")
        })?;
        let sql = render_select_by_pk(renderer.as_ref(), table, pk_column, pk_values);
        self.run_read_only_query(&sql).await
    }

    /// Generate logical SQL/BSON dump for schema & data.
    async fn generate_logical_dump(&self) -> Result<String, AppError> {
        Err(AppError::new(
            "generate_logical_dump is not supported for this engine",
        ))
    }

    /// Stream logical SQL/BSON dump directly to a file path using buffered I/O.
    /// Drivers with streaming implementations write directly to disk without buffering the
    /// entire database dump in RAM.
    async fn backup_to_path(&self, output_path: &std::path::Path) -> Result<(), AppError> {
        let dump = self.generate_logical_dump().await?;
        let file = std::fs::File::create(output_path).map_err(|e| AppError::new(e.to_string()))?;
        let mut writer = std::io::BufWriter::new(file);
        std::io::Write::write_all(&mut writer, dump.as_bytes())
            .map_err(|e| AppError::new(e.to_string()))?;
        std::io::Write::flush(&mut writer).map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    /// Replay a parsed backup script. `on_progress` receives the number of statements
    /// processed so far. Without `continue_on_error` the first failure returns `Err`.
    /// Default: statements run one by one via `run_query` (no wrapping transaction).
    async fn execute_script(
        &self,
        statements: &[String],
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize) + Send + Sync),
    ) -> Result<ScriptOutcome, AppError> {
        self.execute_script_in(None, statements, continue_on_error, on_progress, None)
            .await
    }

    /// Return the connection's currently selected namespace (schema for PostgreSQL,
    /// database for MongoDB, logical DB index string for Redis), if any.
    fn current_namespace(&self) -> Option<String> {
        None
    }

    /// Whether MCP can safely bind an approved write to its displayed target.
    fn supports_mcp_write_approval(&self) -> bool {
        false
    }

    async fn list_schemas_in(&self, _namespace: Option<&str>) -> Result<Vec<SchemaInfo>, AppError> {
        self.list_schemas().await
    }

    async fn list_tables_in(&self, _namespace: Option<&str>) -> Result<Vec<TableInfo>, AppError> {
        self.list_tables().await
    }

    /// Like `list_tables_in`, but says whether the list was cut short. Engines that always
    /// return every table keep this default.
    async fn list_table_listing_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<TableListing, AppError> {
        Ok(TableListing {
            tables: self.list_tables_in(namespace).await?,
            truncated: false,
        })
    }

    async fn describe_table_in(
        &self,
        _namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ColumnInfo>, AppError> {
        self.describe_table(table).await
    }

    async fn describe_schema_in(
        &self,
        _namespace: Option<&str>,
    ) -> Result<Vec<TableSchemaInfo>, AppError> {
        self.describe_schema().await
    }

    async fn get_refactor_preview_in(
        &self,
        _namespace: Option<&str>,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        self.get_refactor_preview(table, column, new_name).await
    }

    async fn list_indexes_in(
        &self,
        _namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<IndexInfo>, AppError> {
        self.list_indexes(table).await
    }

    async fn list_foreign_keys_in(
        &self,
        _namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, AppError> {
        self.list_foreign_keys(table).await
    }

    async fn list_all_foreign_keys_in(
        &self,
        _namespace: Option<&str>,
    ) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
        self.list_all_foreign_keys().await
    }

    async fn count_rows_in(&self, _namespace: Option<&str>, table: &str) -> Result<u64, AppError> {
        self.count_rows(table).await
    }

    async fn run_query_in(
        &self,
        _namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_query(sql).await
    }

    async fn run_read_only_query_in(
        &self,
        _namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_read_only_query(sql).await
    }

    #[allow(clippy::too_many_arguments)]
    async fn query_collection_in(
        &self,
        _namespace: Option<&str>,
        collection: &str,
        filter_json: &str,
        project_json: Option<&str>,
        sort_json: Option<&str>,
        sort_field: Option<&str>,
        sort_asc: bool,
        limit: i64,
        skip: u64,
    ) -> Result<QueryResult, AppError> {
        self.query_collection(
            collection,
            filter_json,
            project_json,
            sort_json,
            sort_field,
            sort_asc,
            limit,
            skip,
        )
        .await
    }

    async fn count_documents_in(
        &self,
        _namespace: Option<&str>,
        table: &str,
        filter_json: &str,
    ) -> Result<u64, AppError> {
        self.count_documents(table, filter_json).await
    }

    async fn aggregate_in(
        &self,
        _namespace: Option<&str>,
        collection: &str,
        pipeline_json: &str,
    ) -> Result<QueryResult, AppError> {
        self.aggregate(collection, pipeline_json).await
    }

    async fn bulk_insert_in(
        &self,
        _namespace: Option<&str>,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        self.bulk_insert(table, columns, rows).await
    }

    async fn fetch_rows_by_pk_in(
        &self,
        _namespace: Option<&str>,
        table: &str,
        pk_column: &str,
        pk_values: &[serde_json::Value],
    ) -> Result<QueryResult, AppError> {
        self.fetch_rows_by_pk(table, pk_column, pk_values).await
    }

    async fn generate_logical_dump_in(&self, _namespace: Option<&str>) -> Result<String, AppError> {
        self.generate_logical_dump().await
    }

    async fn backup_to_path_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
    ) -> Result<(), AppError> {
        if namespace.is_none() {
            return self.backup_to_path(output_path).await;
        }
        let dump = self.generate_logical_dump_in(namespace).await?;
        let file = std::fs::File::create(output_path).map_err(|e| AppError::new(e.to_string()))?;
        let mut writer = std::io::BufWriter::new(file);
        std::io::Write::write_all(&mut writer, dump.as_bytes())
            .map_err(|e| AppError::new(e.to_string()))?;
        std::io::Write::flush(&mut writer).map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    /// Stream with cooperative cancellation when supported by the driver.
    async fn backup_to_path_cancellable_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        _cancellation: &crate::backup_cancellation::BackupCancellation,
    ) -> Result<(), AppError> {
        self.backup_to_path_in(namespace, output_path).await
    }

    async fn execute_script_in(
        &self,
        namespace: Option<&str>,
        statements: &[String],
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<ScriptOutcome, AppError> {
        let total = statements.len();
        let mut outcome = ScriptOutcome::default();
        for (i, stmt) in statements.iter().enumerate() {
            if crate::restore_cancellation::cancelled(cancellation) {
                return Ok(outcome.cancelled());
            }
            if i + 1 == total && !crate::restore_cancellation::begin_finish(cancellation) {
                return Ok(outcome.cancelled());
            }
            if let Err(e) = self.run_query_in(namespace, stmt).await {
                let message = format!("Error at statement {}/{}: {}", i + 1, total, e);
                if !continue_on_error {
                    return Err(AppError::new(message));
                }
                outcome = outcome.with_error(message);
            }
            on_progress(i + 1);
        }
        if !crate::restore_cancellation::begin_finish(cancellation) {
            return Ok(outcome.cancelled());
        }
        Ok(outcome)
    }
}

/// Result of `Driver::execute_script` when it ran to the end.
#[derive(Debug, Default)]
pub struct ScriptOutcome {
    pub error_count: usize,
    pub first_error: Option<String>,
    pub cancelled: bool,
}

impl ScriptOutcome {
    #[must_use]
    pub fn with_error(self, message: String) -> Self {
        Self {
            error_count: self.error_count + 1,
            first_error: self.first_error.or(Some(message)),
            cancelled: self.cancelled,
        }
    }

    #[must_use]
    pub fn cancelled(self) -> Self {
        Self {
            cancelled: true,
            ..self
        }
    }
}

/// Remove leading SQL line comments (-- ...), JS line comments (// ...), and block comments (/* ... */).
pub fn strip_leading_comments(mut sql: &str) -> &str {
    loop {
        sql = sql.trim_start();
        if sql.starts_with("--") || sql.starts_with("//") {
            if let Some(pos) = sql.find('\n') {
                sql = &sql[pos + 1..];
            } else {
                return "";
            }
        } else if sql.starts_with("/*") {
            if let Some(pos) = sql.find("*/") {
                sql = &sql[pos + 2..];
            } else {
                return "";
            }
        } else {
            break;
        }
    }
    sql
}

/// Split an SQL script into individual statements by semicolon `;`,
/// taking care not to split semicolons inside strings (`'...'`),
/// double-quoted identifiers (`"..."`), backticks (`` `...` ``),
/// comments (`--` and `/* */`), and PostgreSQL dollar-quoted strings (`$$...$$` or `$tag$...$tag$`).
pub(crate) fn schema_script_statements(sql: &str) -> Result<Vec<String>, AppError> {
    let statements = split_sql_statements(sql);
    if statements.is_empty() {
        return Err(AppError::new("Schema script is empty"));
    }
    for statement in &statements {
        let first = strip_leading_comments(statement)
            .split(|ch: char| !ch.is_ascii_alphabetic())
            .next()
            .unwrap_or("")
            .to_ascii_uppercase();
        if !matches!(first.as_str(), "CREATE" | "ALTER" | "DROP" | "RENAME") {
            return Err(AppError::new(
                "Only schema DDL statements are allowed in schema scripts",
            ));
        }
    }
    Ok(statements)
}

pub fn split_sql_statements(sql: &str) -> Vec<String> {
    let mut statements = Vec::new();
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut start = 0;

    while i < len {
        // Line comment: -- ... \n
        if bytes[i] == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comment: /* ... */
        if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            } else {
                i = len;
            }
            continue;
        }

        // Single-quote string: '...'
        if bytes[i] == b'\'' {
            i += 1;
            while i < len {
                if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2; // escaped ''
                    } else {
                        i += 1; // closing '
                        break;
                    }
                } else if bytes[i] == b'\\' && i + 1 < len {
                    i += 2; // escaped \char
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Double-quote identifier: "..."
        if bytes[i] == b'"' {
            i += 1;
            while i < len {
                if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        i += 2; // escaped ""
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Backtick identifier: `...`
        if bytes[i] == b'`' {
            i += 1;
            while i < len {
                if bytes[i] == b'`' {
                    if i + 1 < len && bytes[i + 1] == b'`' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // PostgreSQL dollar-quoted string: $tag$...$tag$ or $$...$$
        if bytes[i] == b'$' {
            let mut tag_end = i + 1;
            while tag_end < len
                && (bytes[tag_end].is_ascii_alphanumeric() || bytes[tag_end] == b'_')
            {
                tag_end += 1;
            }
            if tag_end < len && bytes[tag_end] == b'$' {
                let tag = &sql[i..=tag_end];
                i = tag_end + 1;
                if let Some(close_offset) = sql[i..].find(tag) {
                    i += close_offset + tag.len();
                } else {
                    i = len;
                }
                continue;
            }
        }

        // Statement separator: ;
        if bytes[i] == b';' {
            let stmt = sql[start..i].trim();
            if !strip_leading_comments(stmt).trim().is_empty() {
                statements.push(stmt.to_string());
            }
            i += 1;
            start = i;
            continue;
        }

        i += 1;
    }

    if start < len {
        let stmt = sql[start..].trim();
        if !strip_leading_comments(stmt).trim().is_empty() {
            statements.push(stmt.to_string());
        }
    }

    statements
}

fn is_read_only_mongo_query(trimmed: &str) -> bool {
    if trimmed.is_empty() {
        return true;
    }
    let upper = trimmed.to_uppercase();
    if upper.starts_with("SELECT") {
        return is_read_only_sql_stmt(trimmed);
    }

    let Some(paren_idx) = trimmed.find('(') else {
        return false;
    };
    let header = trimmed[..paren_idx].trim();
    let Some(dot_idx) = header.rfind('.') else {
        return false;
    };
    let prefix = header[..dot_idx].trim();
    let method = header[dot_idx + 1..].trim();

    if !prefix.to_ascii_lowercase().starts_with("db.") || prefix.len() <= 3 {
        return false;
    }

    let is_read_method = matches!(
        method.to_ascii_lowercase().as_str(),
        "find"
            | "findone"
            | "count"
            | "countdocuments"
            | "estimateddocumentcount"
            | "distinct"
            | "aggregate"
    );
    if !is_read_method {
        return false;
    }

    let Some((first_args, mut after)) = mongo_utils::extract_parens(&trimmed[paren_idx..]) else {
        return false;
    };

    if method.eq_ignore_ascii_case("aggregate")
        && (first_args.contains("$out") || first_args.contains("$merge"))
    {
        return false;
    }

    after = after.trim().trim_end_matches(';').trim();
    while !after.is_empty() {
        let Some(rest) = after.strip_prefix('.') else {
            return false;
        };
        let Some(next_paren) = rest.find('(') else {
            return false;
        };
        let chained_method = rest[..next_paren].trim().to_ascii_lowercase();
        let is_safe_chain = matches!(
            chained_method.as_str(),
            "sort"
                | "limit"
                | "skip"
                | "project"
                | "projection"
                | "hint"
                | "collation"
                | "batchsize"
                | "maxtimems"
                | "pretty"
                | "toarray"
                | "count"
                | "itcount"
                | "explain"
        );
        if !is_safe_chain {
            return false;
        }
        let Some((_, next_after)) = mongo_utils::extract_parens(&rest[next_paren..]) else {
            return false;
        };
        after = next_after.trim().trim_end_matches(';').trim();
    }

    true
}

fn extract_sql_keywords(sql: &str) -> Vec<String> {
    let mut words = Vec::new();
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        // Line comments: -- ... \n or // ... \n
        if (bytes[i] == b'-' && i + 1 < len && bytes[i + 1] == b'-')
            || (bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'/')
        {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comment: /* ... */
        if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            } else {
                i = len;
            }
            continue;
        }

        // Single-quote string: '...'
        if bytes[i] == b'\'' {
            i += 1;
            while i < len {
                if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Double-quote identifier: "..."
        if bytes[i] == b'"' {
            i += 1;
            while i < len {
                if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Backtick identifier: `...`
        if bytes[i] == b'`' {
            i += 1;
            while i < len {
                if bytes[i] == b'`' {
                    if i + 1 < len && bytes[i + 1] == b'`' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // PostgreSQL dollar-quoted string: $tag$...$tag$ or $$...$$
        if bytes[i] == b'$' {
            let mut tag_end = i + 1;
            while tag_end < len
                && (bytes[tag_end].is_ascii_alphanumeric() || bytes[tag_end] == b'_')
            {
                tag_end += 1;
            }
            if tag_end < len && bytes[tag_end] == b'$' {
                let tag = &sql[i..=tag_end];
                i = tag_end + 1;
                if let Some(close_offset) = sql[i..].find(tag) {
                    i += close_offset + tag.len();
                } else {
                    i = len;
                }
                continue;
            }
        }

        // Keyword / identifier
        if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
            let start = i;
            i += 1;
            while i < len
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'$')
            {
                i += 1;
            }
            words.push(sql[start..i].to_ascii_uppercase());
            continue;
        }

        i += 1;
    }

    words
}

fn is_read_only_sql_stmt(stmt: &str) -> bool {
    let mut rest = strip_leading_comments(stmt).trim();
    if rest.is_empty() {
        return true;
    }

    // Allow leading '(' (and comments/whitespace between parens) before SELECT / WITH / VALUES
    while let Some(after_paren) = rest.strip_prefix('(') {
        rest = strip_leading_comments(after_paren).trim();
    }

    if !rest
        .as_bytes()
        .first()
        .is_some_and(|b| b.is_ascii_alphabetic())
    {
        return false;
    }

    let words = extract_sql_keywords(stmt);
    let Some(first_word) = words.first().map(String::as_str) else {
        return false;
    };

    let is_query_keyword = matches!(
        first_word,
        "SELECT"
            | "SHOW"
            | "DESCRIBE"
            | "DESC"
            | "EXPLAIN"
            | "PRAGMA"
            | "VALUES"
            | "WITH"
            | "TABLE"
    );

    if !is_query_keyword {
        return false;
    }

    let check_into = matches!(first_word, "SELECT" | "WITH" | "EXPLAIN");

    for (idx, word) in words.iter().enumerate() {
        match word.as_str() {
            "INSERT" | "DELETE" | "DROP" | "ALTER" | "TRUNCATE" | "CREATE" | "REPLACE"
            | "MERGE" | "GRANT" | "REVOKE" | "COPY" | "CALL" | "DO" | "EXEC" | "EXECUTE"
            | "SET" | "RESET" | "VACUUM" | "REINDEX" | "CLUSTER" | "COMMENT" | "SECURITY"
            | "LOCK" => {
                return false;
            }
            "UPDATE" => {
                // Allow `FOR UPDATE` and `FOR NO KEY UPDATE`
                let prev = idx
                    .checked_sub(1)
                    .and_then(|p| words.get(p))
                    .map(String::as_str);
                let allowed_for_update = prev == Some("FOR")
                    || (prev == Some("KEY")
                        && idx >= 3
                        && words.get(idx - 2).map(String::as_str) == Some("NO")
                        && words.get(idx - 3).map(String::as_str) == Some("FOR"));
                if !allowed_for_update {
                    return false;
                }
            }
            "INTO" if check_into => {
                return false;
            }
            _ => {}
        }
    }

    true
}

/// `SELECT * FROM <table_sql> WHERE <pk> IN (<literals>)` where `table_sql` is already quoted.
#[must_use]
pub(crate) fn render_select_from(
    renderer: &dyn export_stream::SqlRenderer,
    table_sql: &str,
    pk_column: &str,
    pk_values: &[serde_json::Value],
) -> String {
    let list = pk_values
        .iter()
        .map(|v| renderer.literal(v))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "SELECT * FROM {table_sql} WHERE {} IN ({list})",
        renderer.quote_ident(pk_column)
    )
}

/// Same, quoting a possibly dotted table name (`schema.table`) per segment.
#[must_use]
pub(crate) fn render_select_by_pk(
    renderer: &dyn export_stream::SqlRenderer,
    table: &str,
    pk_column: &str,
    pk_values: &[serde_json::Value],
) -> String {
    let table_sql = table
        .split('.')
        .map(|part| renderer.quote_ident(part))
        .collect::<Vec<_>>()
        .join(".");
    render_select_from(renderer, &table_sql, pk_column, pk_values)
}

/// Check if a query statement is safe for Read-Only mode across engines.
pub fn is_read_only_query(engine: &str, query: &str) -> bool {
    let stripped = strip_leading_comments(query);
    let trimmed = stripped.trim();

    if engine == "mongodb" {
        return is_read_only_mongo_query(trimmed);
    }

    if engine == "redis" {
        let upper = trimmed.to_uppercase();
        let cmd = upper.split_whitespace().next().unwrap_or("");
        return matches!(
            cmd,
            "GET"
                | "MGET"
                | "HGET"
                | "HGETALL"
                | "HKEYS"
                | "HVALS"
                | "HLEN"
                | "LRANGE"
                | "LLEN"
                | "SMEMBERS"
                | "SCARD"
                | "ZRANGE"
                | "ZCARD"
                | "TTL"
                | "PTTL"
                | "EXISTS"
                | "TYPE"
                | "KEYS"
                | "SCAN"
                | "INFO"
                | "PING"
                | "DBSIZE"
        );
    }

    let stmts = split_sql_statements(query);
    if stmts.is_empty() {
        return trimmed.is_empty();
    }

    stmts.iter().all(|stmt| is_read_only_sql_stmt(stmt))
}

/// Shared by PostgresDriver and MysqlDriver run_query.
/// Returns true if all statements in the query are read-only row-returning queries.
pub(crate) fn is_select(sql: &str) -> bool {
    if strip_leading_comments(sql).trim().is_empty() {
        return false;
    }
    let stmts = split_sql_statements(sql);
    if stmts.is_empty() {
        return false;
    }
    stmts.iter().all(|stmt| is_read_only_sql_stmt(stmt))
}

/// Append LIMIT <limit> to a SELECT query if it doesn't already contain a top-level LIMIT.
/// This prevents runaway SELECT * from sending millions of rows over the wire.
pub(crate) fn apply_server_limit(sql: &str, limit: usize) -> String {
    let stripped = strip_leading_comments(sql).trim();
    let upper = stripped.to_uppercase();

    // Only apply to SELECT or WITH statements, not EXPLAIN, SHOW, DESC, or DML
    if !(upper.starts_with("SELECT") || upper.starts_with("WITH")) {
        return sql.to_string();
    }

    // Do not append if the query already has a top-level LIMIT
    if has_top_level_limit(stripped) {
        return sql.to_string();
    }

    // Do not append if query has FOR UPDATE / FOR SHARE at the end
    if upper.contains("FOR UPDATE") || upper.contains("FOR SHARE") {
        return sql.to_string();
    }

    format!("{stripped}\nLIMIT {limit}")
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

pub(crate) fn has_top_level_limit(sql: &str) -> bool {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut paren_depth: usize = 0;

    while i < len {
        let b = bytes[i];

        // Single-quote string: '...'
        if b == b'\'' {
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else if bytes[i] == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Double-quote identifier: "..."
        if b == b'"' {
            i += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Backtick identifier: `...`
        if b == b'`' {
            i += 1;
            while i < len {
                if bytes[i] == b'`' {
                    if i + 1 < len && bytes[i + 1] == b'`' {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // PostgreSQL dollar-quoted string: $tag$...$tag$ or $$...$$
        if b == b'$' {
            let mut tag_end = i + 1;
            while tag_end < len
                && (bytes[tag_end].is_ascii_alphanumeric() || bytes[tag_end] == b'_')
            {
                tag_end += 1;
            }
            if tag_end < len && bytes[tag_end] == b'$' {
                let tag = &sql[i..=tag_end];
                i = tag_end + 1;
                if let Some(close_offset) = sql[i..].find(tag) {
                    i += close_offset + tag.len();
                } else {
                    i = len;
                }
                continue;
            }
        }

        // Line comment: -- ... \n
        if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comment: /* ... */
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            } else {
                i = len;
            }
            continue;
        }

        if b == b'(' {
            paren_depth += 1;
            i += 1;
            continue;
        }

        if b == b')' {
            paren_depth = paren_depth.saturating_sub(1);
            i += 1;
            continue;
        }

        if paren_depth == 0
            && (i == 0 || !is_ident_char(bytes[i - 1]))
            && i + 5 <= len
            && bytes[i..i + 5].eq_ignore_ascii_case(b"LIMIT")
            && (i + 5 == len || !is_ident_char(bytes[i + 5]))
        {
            return true;
        }

        i += 1;
    }

    false
}

fn percent_encode(s: &str) -> String {
    let mut encoded = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(b as char);
            }
            _ => {
                encoded.push_str(&format!("%{:02X}", b));
            }
        }
    }
    encoded
}

fn append_query_param(url: &str, key: &str, value: &str) -> String {
    let separator = if url.contains('?') { "&" } else { "?" };
    format!("{}{}{}={}", url, separator, key, percent_encode(value))
}

/// This build's Redis client has no TLS support, so a connection that asks for TLS must fail
/// instead of silently falling back to plaintext `redis://`.
fn ensure_redis_tls_supported(config: &ConnectionConfig) -> Result<(), AppError> {
    let wants_tls = config.ssl.as_ref().is_some_and(|ssl| ssl.enabled)
        || config
            .connection_string
            .get(..9)
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("rediss://"));
    if wants_tls {
        return Err(AppError::new(
            "TLS (rediss://) is not supported for Redis connections yet",
        ));
    }
    Ok(())
}

/// Whether connection setup consumes the configured URI instead of only its fields.
pub(crate) fn uses_connection_string(engine: &str) -> bool {
    !matches!(engine, "postgres" | "mysql")
}

/// The ONLY place that matches on engine type.
pub async fn connect(config: &ConnectionConfig) -> Result<Arc<dyn Driver>, AppError> {
    match config.db_type.as_str() {
        "postgres" => {
            let mut url = format!(
                "postgres://{}:{}@{}:{}/{}",
                percent_encode(&config.username),
                percent_encode(&config.password),
                config.host,
                config.port,
                config.database
            );

            let mut query_params = Vec::new();
            if let Some(ref ssl) = config.ssl {
                if ssl.enabled {
                    let pg_ssl_mode = match ssl.mode.as_str() {
                        "disable" => "disable",
                        "prefer" => "prefer",
                        "require" => "require",
                        "verify-ca" => "verify-ca",
                        "verify-full" => "verify-full",
                        other => {
                            return Err(AppError::new(format!(
                                "Unsupported SSL mode for PostgreSQL: {other}"
                            )))
                        }
                    };
                    query_params.push(format!("sslmode={}", pg_ssl_mode));
                    if let Some(ref ca) = ssl.ca_cert_path {
                        if !ca.is_empty() {
                            query_params.push(format!("sslrootcert={}", percent_encode(ca)));
                        }
                    }
                    if let Some(ref cert) = ssl.client_cert_path {
                        if !cert.is_empty() {
                            query_params.push(format!("sslcert={}", percent_encode(cert)));
                        }
                    }
                    if let Some(ref key) = ssl.client_key_path {
                        if !key.is_empty() {
                            query_params.push(format!("sslkey={}", percent_encode(key)));
                        }
                    }
                } else {
                    query_params.push("sslmode=disable".to_string());
                }
            }

            if !query_params.is_empty() {
                url.push_str(&format!("?{}", query_params.join("&")));
            }

            let max_pool_size = config
                .advanced
                .as_ref()
                .and_then(|a| a.max_pool_size)
                .unwrap_or(10);
            let acquire_timeout = config
                .advanced
                .as_ref()
                .and_then(|a| a.connect_timeout_sec)
                .unwrap_or(5);
            let statement_timeout_ms = config
                .advanced
                .as_ref()
                .and_then(|a| a.query_timeout_sec)
                .map(|s| s * 1000)
                .or(Some(30_000));
            let pool =
                db::connect_postgres(&url, max_pool_size, acquire_timeout, statement_timeout_ms)
                    .await?;
            if let Some(ref adv) = config.advanced {
                if let Some(ref init_sql) = adv.init_sql {
                    if !init_sql.is_empty() {
                        sqlx::query(init_sql).execute(&pool).await.map_err(|e| {
                            AppError::new(format!("Failed to execute startup SQL: {}", e))
                        })?;
                    }
                }
            }

            Ok(Arc::new(postgres::PostgresDriver {
                pool,
                schema: std::sync::RwLock::new("public".to_string()),
                type_cache: std::sync::RwLock::new(std::collections::HashMap::new()),
            }))
        }
        "mysql" => {
            let mut url = format!(
                "mysql://{}:{}@{}:{}/{}",
                percent_encode(&config.username),
                percent_encode(&config.password),
                config.host,
                config.port,
                config.database
            );

            let mut query_params = Vec::new();
            if let Some(ref ssl) = config.ssl {
                if ssl.enabled {
                    let mysql_ssl_mode = match ssl.mode.as_str() {
                        "prefer" => "PREFERRED",
                        "require" => "REQUIRED",
                        "verify-ca" => "VERIFY_CA",
                        "verify-full" => "VERIFY_IDENTITY",
                        "disable" => "DISABLED",
                        other => {
                            return Err(AppError::new(format!(
                                "Unsupported SSL mode for MySQL: {other}"
                            )))
                        }
                    };
                    query_params.push(format!("ssl-mode={}", mysql_ssl_mode));
                    if let Some(ref ca) = ssl.ca_cert_path {
                        if !ca.is_empty() {
                            query_params.push(format!("ssl-ca={}", percent_encode(ca)));
                        }
                    }
                    if let Some(ref cert) = ssl.client_cert_path {
                        if !cert.is_empty() {
                            query_params.push(format!("ssl-cert={}", percent_encode(cert)));
                        }
                    }
                    if let Some(ref key) = ssl.client_key_path {
                        if !key.is_empty() {
                            query_params.push(format!("ssl-key={}", percent_encode(key)));
                        }
                    }
                } else {
                    query_params.push("ssl-mode=DISABLED".to_string());
                }
            }

            if !query_params.is_empty() {
                url.push_str(&format!("?{}", query_params.join("&")));
            }

            let max_pool_size = config
                .advanced
                .as_ref()
                .and_then(|a| a.max_pool_size)
                .unwrap_or(10);
            let acquire_timeout = config
                .advanced
                .as_ref()
                .and_then(|a| a.connect_timeout_sec)
                .unwrap_or(5);
            let statement_timeout_ms = config
                .advanced
                .as_ref()
                .and_then(|a| a.query_timeout_sec)
                .map(|s| s * 1000)
                .or(Some(30_000));
            let pool =
                db::connect_mysql(&url, max_pool_size, acquire_timeout, statement_timeout_ms)
                    .await?;
            if let Some(ref adv) = config.advanced {
                if let Some(ref init_sql) = adv.init_sql {
                    if !init_sql.is_empty() {
                        sqlx::query(init_sql).execute(&pool).await.map_err(|e| {
                            AppError::new(format!("Failed to execute startup SQL: {}", e))
                        })?;
                    }
                }
            }

            Ok(Arc::new(mysql::MysqlDriver { pool }))
        }
        "mongodb" => {
            if config.connection_string.is_empty() {
                return Err(AppError::new("MongoDB requires a connection string"));
            }
            let mut conn_str = config.connection_string.clone();
            if let Some(ref ssl) = config.ssl {
                if ssl.enabled {
                    conn_str = append_query_param(&conn_str, "tls", "true");
                    if ssl.skip_verify {
                        conn_str = append_query_param(&conn_str, "tlsInsecure", "true");
                    }
                    if let Some(ref ca) = ssl.ca_cert_path {
                        if !ca.is_empty() {
                            conn_str = append_query_param(&conn_str, "tlsCAFile", ca);
                        }
                    }
                    if let Some(ref cert) = ssl.client_cert_path {
                        if !cert.is_empty() {
                            conn_str = append_query_param(&conn_str, "tlsCertificateKeyFile", cert);
                        }
                    }
                }
            }

            let options = db::mongo_options(&conn_str).await?;
            let default_db = options.default_database.clone();
            let client = mongodb::Client::with_options(options.clone())?;
            // Explicit Database field wins; otherwise use the default database
            // from the connection string; only then fall back to Mongo's "test".
            let initial = if !config.database.is_empty() {
                config.database.clone()
            } else {
                default_db.unwrap_or_else(|| "test".to_string())
            };
            Ok(Arc::new(mongo::MongoDriver::with_cancellation_options(
                client, initial, options,
            )))
        }
        "redis" => {
            ensure_redis_tls_supported(config)?;
            let conn_url = if config.connection_string.is_empty()
                || (!config.connection_string.starts_with("redis://")
                    && !config.connection_string.starts_with("rediss://"))
            {
                if !config.password.is_empty() {
                    if !config.username.is_empty() {
                        format!(
                            "redis://{}:{}@{}:{}/",
                            percent_encode(&config.username),
                            percent_encode(&config.password),
                            config.host,
                            config.port
                        )
                    } else {
                        format!(
                            "redis://:{}@{}:{}/",
                            percent_encode(&config.password),
                            config.host,
                            config.port
                        )
                    }
                } else {
                    format!("redis://{}:{}/", config.host, config.port)
                }
            } else {
                config.connection_string.clone()
            };
            let client =
                ::redis::Client::open(conn_url).map_err(|e| AppError::new(e.to_string()))?;
            let manager = redis::RedisConnection::connect(&client)
                .await
                .map_err(|e| AppError::new(e.to_string()))?;
            let driver = Arc::new(redis::RedisDriver::new(client, manager).await);
            if !config.database.is_empty() {
                let _ = driver.set_database(&config.database).await;
            }
            Ok(driver)
        }
        t => Err(AppError::new(format!("Unsupported db type: {t}"))),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    struct HiddenTableDriver;

    #[test]
    fn redis_tls_requests_are_refused_instead_of_downgraded() {
        let plain = ConnectionConfig {
            db_type: "redis".into(),
            ..Default::default()
        };
        assert!(ensure_redis_tls_supported(&plain).is_ok());
        let by_uri = ConnectionConfig {
            connection_string: "rediss://cache:6380/0".into(),
            ..plain.clone()
        };
        assert!(ensure_redis_tls_supported(&by_uri).is_err());
        let upper = ConnectionConfig {
            connection_string: "REDISS://cache:6380/0".into(),
            ..plain.clone()
        };
        assert!(ensure_redis_tls_supported(&upper).is_err());
        let by_flag = ConnectionConfig {
            ssl: Some(crate::model::SslConfig {
                enabled: true,
                mode: "require".into(),
                ca_cert_path: None,
                client_cert_path: None,
                client_key_path: None,
                skip_verify: false,
            }),
            ..plain
        };
        assert!(ensure_redis_tls_supported(&by_flag).is_err());
    }
    #[async_trait]
    impl Driver for HiddenTableDriver {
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
        async fn describe_table(&self, _table: &str) -> Result<Vec<ColumnInfo>, AppError> {
            Ok(vec![])
        }
        async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
            unimplemented!()
        }
        async fn get_refactor_preview(
            &self,
            _table: &str,
            _column: Option<&str>,
            _new_name: &str,
        ) -> Result<RefactorPreview, AppError> {
            unimplemented!()
        }
        async fn list_indexes(&self, _table: &str) -> Result<Vec<IndexInfo>, AppError> {
            unimplemented!()
        }
        async fn count_rows(&self, _table: &str) -> Result<u64, AppError> {
            unimplemented!()
        }
        async fn run_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
            unimplemented!()
        }
    }

    #[tokio::test]
    async fn comparison_rejects_inaccessible_or_missing_table_metadata() {
        let result = HiddenTableDriver
            .fetch_table_for_compare("hidden", &["id".into()], 100)
            .await;
        assert!(
            result.is_err(),
            "empty metadata must not be interpreted as an empty table"
        );
    }

    #[tokio::test]
    #[ignore = "requires a PostgreSQL fixture with a restricted review_limited user"]
    async fn comparison_rejects_postgres_table_hidden_by_permissions() {
        let url = std::env::var("REVIEW_RESTRICTED_POSTGRES_URL")
            .expect("REVIEW_RESTRICTED_POSTGRES_URL must point to the isolated fixture");
        let driver = postgres::PostgresDriver {
            pool: sqlx::PgPool::connect(&url)
                .await
                .expect("connect to fixture"),
            schema: std::sync::RwLock::new("public".into()),
            type_cache: std::sync::RwLock::new(std::collections::HashMap::new()),
        };
        assert!(driver
            .describe_table("review_hidden")
            .await
            .unwrap()
            .is_empty());
        let result = driver
            .fetch_table_for_compare("review_hidden", &["id".into()], 100)
            .await;
        assert!(
            result.is_err(),
            "restricted source must not become an empty result"
        );
    }

    #[tokio::test]
    async fn connect_rejects_unknown_engine() {
        let cfg = ConnectionConfig {
            id: "x".into(),
            name: "x".into(),
            db_type: "sqlite".into(),
            host: String::new(),
            port: 0,
            database: String::new(),
            username: String::new(),
            password: String::new(),
            connection_string: String::new(),
            ssh_tunnel: None,
            ssl: None,
            advanced: None,
            schema_filter: None,
            group: None,
        };
        let err = match connect(&cfg).await {
            Ok(_) => panic!("expected unknown engine to be rejected"),
            Err(e) => e,
        };
        assert!(err.0.contains("Unsupported db type"));
    }

    #[test]
    fn test_strip_leading_comments() {
        let sql = "-- single line comment\nSELECT * FROM users;";
        assert_eq!(strip_leading_comments(sql), "SELECT * FROM users;");

        let sql2 = "/* multi-line\ncomment */ SELECT 1;";
        assert_eq!(strip_leading_comments(sql2), "SELECT 1;");

        let sql3 = "-- first\n/* second */\n-- third\nUPDATE x SET a = 1;";
        assert_eq!(strip_leading_comments(sql3), "UPDATE x SET a = 1;");
    }

    #[test]
    fn test_split_sql_statements_basic() {
        let sql = "SELECT 1; SELECT 2;";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts, vec!["SELECT 1", "SELECT 2"]);
    }

    #[test]
    fn test_split_sql_statements_with_strings_and_comments() {
        let sql = r#"
            BEGIN;
            -- 1. Update match mode
            UPDATE competitions SET match_mode = 'NO;OPPONENT' WHERE slug = 'test;1';
            /* 2. Insert bot */
            INSERT INTO bots (id, name, code) VALUES ('1', "Bot;Name", 'def run(): return "val;";');
            COMMIT;
        "#;
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts.len(), 4);
        assert_eq!(stmts[0], "BEGIN");
        assert!(stmts[1].contains("UPDATE competitions"));
        assert!(stmts[1].contains("'NO;OPPONENT'"));
        assert!(stmts[2].contains("INSERT INTO bots"));
        assert!(stmts[2].contains("'def run(): return \"val;\";'"));
        assert_eq!(stmts[3], "COMMIT");
    }

    #[test]
    fn test_split_sql_statements_dollar_quotes() {
        let sql = r#"
            CREATE FUNCTION test() RETURNS void AS $$
            BEGIN
                SELECT 1;
                UPDATE t SET v = 2;
            END;
            $$ LANGUAGE plpgsql;
            SELECT * FROM test();
        "#;
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].starts_with("CREATE FUNCTION"));
        assert_eq!(stmts[1], "SELECT * FROM test()");
    }

    #[test]
    fn test_is_select_with_comments_and_returning() {
        let sql = "-- fetch users\nSELECT * FROM users;";
        assert!(is_select(sql));

        let trailing_comment = "SELECT * FROM users;\n-- trailing comment";
        assert_eq!(
            split_sql_statements(trailing_comment),
            vec!["SELECT * FROM users"]
        );
        assert!(is_select(trailing_comment));
        assert!(is_read_only_query("postgres", trailing_comment));

        let step_into = "SELECT 'step into the room'";
        assert!(is_read_only_query("postgres", step_into));
        assert!(is_select(step_into));

        let explain_for_update = "EXPLAIN SELECT * FROM users FOR UPDATE";
        assert!(is_read_only_query("postgres", explain_for_update));
        assert!(is_select(explain_for_update));

        let cte_delete = "WITH d AS (DELETE  FROM t RETURNING *) SELECT * FROM d";
        assert!(!is_read_only_query("postgres", cte_delete));
        assert!(!is_select(cte_delete));

        let update_returning = "UPDATE users SET active = true RETURNING id, name;";
        assert!(!is_select(update_returning));

        let delete_returning = "DELETE FROM users WHERE id = 1 RETURNING *;";
        assert!(!is_select(delete_returning));

        let multi_stmt_injection = "SELECT 1; DROP TABLE users;";
        assert!(!is_select(multi_stmt_injection));
        assert!(!is_read_only_query("postgres", multi_stmt_injection));

        let select_into_newline = "SELECT *\nINTO\nnew_table FROM users;";
        assert!(!is_read_only_query("postgres", select_into_newline));
        assert!(!is_select(select_into_newline));

        let regular_update = "UPDATE users SET active = true WHERE id = 1;";
        assert!(!is_select(regular_update));
    }

    #[test]
    fn rejects_audit_write_statements_disguised_as_reads() {
        assert!(!is_read_only_query(
            "postgres",
            "SELECT * INTO audit_copy FROM users"
        ));
        assert!(!is_read_only_query(
            "mongodb",
            r#"db.users.aggregate([{"$out":"users_copy"}])"#
        ));
        assert!(!is_read_only_query(
            "mongodb",
            r#"db.users.aggregate([{"$merge":{"into":"users_copy"}}])"#
        ));
        assert!(!is_read_only_query("redis", "SET audit_key value"));
    }

    #[test]
    fn select_by_pk_quotes_identifiers_and_escapes_values() {
        use crate::drivers::sql_render::{MysqlRenderer, PgRenderer};
        let pg = render_select_by_pk(
            &PgRenderer,
            "public.users",
            "id",
            &[
                serde_json::json!(1),
                serde_json::json!("x'); DROP TABLE users;--"),
            ],
        );
        assert_eq!(
            pg,
            "SELECT * FROM \"public\".\"users\" WHERE \"id\" IN (1, 'x''); DROP TABLE users;--')"
        );
        let my = render_select_by_pk(&MysqlRenderer, "us`ers", "id", &[serde_json::json!("a\\b")]);
        assert_eq!(my, "SELECT * FROM `us``ers` WHERE `id` IN ('a\\\\b')");
    }

    #[test]
    fn accepts_plain_reads() {
        assert!(is_read_only_query("postgres", "SELECT 1"));
        assert!(is_read_only_query("mongodb", "db.users.find({})"));
        assert!(is_read_only_query("redis", "GET k"));
    }

    #[test]
    fn test_is_read_only_mongo_queries() {
        assert!(is_read_only_query(
            "mongodb",
            r#"db.users.find({"name": "ada"}).sort({"age": -1}).limit(10)"#
        ));
        assert!(is_read_only_query("mongodb", "db.users.countDocuments({})"));
        assert!(is_read_only_query(
            "mongodb",
            r#"db.users.aggregate([{"$match": {"active": true}}])"#
        ));
        assert!(!is_read_only_query(
            "mongodb",
            r#"db.users.insert({"trick": ".find("})"#
        ));
        assert!(!is_read_only_query(
            "mongodb",
            r#"db.users.aggregate([{"$match": {}}, {"$out": "copy"}])"#
        ));
        assert!(!is_read_only_query(
            "mongodb",
            r#"db.users.aggregate([{"$merge": {"into": "copy"}}])"#
        ));
    }

    #[test]
    fn test_apply_server_limit() {
        assert_eq!(
            apply_server_limit("SELECT * FROM users", 5001),
            "SELECT * FROM users\nLIMIT 5001"
        );
        assert_eq!(
            apply_server_limit("SELECT * FROM users LIMIT 10", 5001),
            "SELECT * FROM users LIMIT 10"
        );
        assert_eq!(
            apply_server_limit("SELECT * FROM (SELECT id FROM users LIMIT 5) AS sub", 5001),
            "SELECT * FROM (SELECT id FROM users LIMIT 5) AS sub\nLIMIT 5001"
        );
        assert_eq!(
            apply_server_limit("INSERT INTO users (name) VALUES ('a') RETURNING *", 5001),
            "INSERT INTO users (name) VALUES ('a') RETURNING *"
        );
        assert_eq!(
            apply_server_limit(
                "SELECT * FROM users -- check limit 10\nWHERE active = true",
                5001
            ),
            "SELECT * FROM users -- check limit 10\nWHERE active = true\nLIMIT 5001"
        );
        assert_eq!(
            apply_server_limit(
                "SELECT * FROM users /* LIMIT 10 */ WHERE active = true",
                5001
            ),
            "SELECT * FROM users /* LIMIT 10 */ WHERE active = true\nLIMIT 5001"
        );
        assert_eq!(
            apply_server_limit("SELECT rate_limit FROM users", 5001),
            "SELECT rate_limit FROM users\nLIMIT 5001"
        );
        assert_eq!(
            apply_server_limit("SELECT * FROM users -- get all", 5001),
            "SELECT * FROM users -- get all\nLIMIT 5001"
        );
    }

    struct ReadOnlyTrackingDriver {
        read_only_called: std::sync::atomic::AtomicBool,
        write_called: std::sync::atomic::AtomicBool,
    }

    #[tokio::test]
    async fn restore_stops_before_the_next_statement_and_retains_completed_progress() {
        let driver = ReadOnlyTrackingDriver {
            read_only_called: std::sync::atomic::AtomicBool::new(false),
            write_called: std::sync::atomic::AtomicBool::new(false),
        };
        let cancel = crate::restore_cancellation::RestoreCancellation::default();
        let progress = std::sync::Mutex::new(Vec::new());
        let result = driver
            .execute_script_in(
                None,
                &["first".into(), "second".into()],
                false,
                &|n| {
                    progress.lock().unwrap().push(n);
                    assert!(cancel.cancel());
                },
                Some(&cancel),
            )
            .await
            .unwrap();
        assert!(result.cancelled);
        assert_eq!(*progress.lock().unwrap(), vec![1]);
    }

    #[tokio::test]
    async fn restore_rejects_cancel_when_the_last_operation_has_started() {
        let driver = ReadOnlyTrackingDriver {
            read_only_called: std::sync::atomic::AtomicBool::new(false),
            write_called: std::sync::atomic::AtomicBool::new(false),
        };
        let cancel = crate::restore_cancellation::RestoreCancellation::default();
        let result = driver
            .execute_script_in(
                None,
                &["only".into()],
                false,
                &|_| assert!(!cancel.cancel()),
                Some(&cancel),
            )
            .await
            .unwrap();
        assert!(!result.cancelled);
    }

    #[async_trait]
    impl Driver for ReadOnlyTrackingDriver {
        async fn ping(&self) -> Result<(), AppError> {
            Ok(())
        }
        async fn list_databases(&self) -> Result<Vec<String>, AppError> {
            Ok(vec![])
        }
        async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
            Ok(vec![])
        }
        async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
            Ok(vec![])
        }
        async fn describe_table(&self, _table: &str) -> Result<Vec<ColumnInfo>, AppError> {
            Ok(vec![])
        }
        async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
            Ok(vec![])
        }
        async fn get_refactor_preview(
            &self,
            _table: &str,
            _column: Option<&str>,
            _new_name: &str,
        ) -> Result<RefactorPreview, AppError> {
            Ok(RefactorPreview {
                dependencies: vec![],
                generated_ddl: String::new(),
            })
        }
        async fn list_indexes(&self, _table: &str) -> Result<Vec<IndexInfo>, AppError> {
            Ok(vec![])
        }
        async fn count_rows(&self, _table: &str) -> Result<u64, AppError> {
            Ok(0)
        }
        async fn set_database(&self, _db: &str) -> Result<(), AppError> {
            Ok(())
        }
        async fn run_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
            self.write_called
                .store(true, std::sync::atomic::Ordering::Relaxed);
            Ok(QueryResult::default())
        }
        async fn run_read_only_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
            self.read_only_called
                .store(true, std::sync::atomic::Ordering::Relaxed);
            Ok(QueryResult::default())
        }
    }

    #[tokio::test]
    async fn default_run_read_only_query_in_preserves_read_only_path_when_namespace_is_some() {
        let driver = ReadOnlyTrackingDriver {
            read_only_called: std::sync::atomic::AtomicBool::new(false),
            write_called: std::sync::atomic::AtomicBool::new(false),
        };
        let _ = driver
            .run_read_only_query_in(Some("analytics"), "SELECT 1")
            .await
            .unwrap();
        assert!(driver
            .read_only_called
            .load(std::sync::atomic::Ordering::Relaxed));
        assert!(!driver
            .write_called
            .load(std::sync::atomic::Ordering::Relaxed));
    }

    #[tokio::test]
    async fn noncancellable_console_read_preserves_the_read_only_driver_path() {
        let driver = ReadOnlyTrackingDriver {
            read_only_called: std::sync::atomic::AtomicBool::new(false),
            write_called: std::sync::atomic::AtomicBool::new(false),
        };
        crate::commands::query::run_console_without_cancellation(
            &driver,
            Some("analytics"),
            "SELECT 1",
            true,
        )
        .await
        .unwrap();
        assert!(driver
            .read_only_called
            .load(std::sync::atomic::Ordering::Relaxed));
        assert!(!driver
            .write_called
            .load(std::sync::atomic::Ordering::Relaxed));
    }

    #[tokio::test]
    async fn mcp_query_dispatch_uses_driver_read_only_path() {
        let driver = ReadOnlyTrackingDriver {
            read_only_called: std::sync::atomic::AtomicBool::new(false),
            write_called: std::sync::atomic::AtomicBool::new(false),
        };
        crate::mcp::tools::execute_classified_query(&driver, Some("analytics"), "SELECT 1", true)
            .await
            .unwrap();
        assert!(driver
            .read_only_called
            .load(std::sync::atomic::Ordering::Relaxed));
        assert!(!driver
            .write_called
            .load(std::sync::atomic::Ordering::Relaxed));

        crate::mcp::tools::execute_classified_query(
            &driver,
            Some("analytics"),
            "DELETE FROM t",
            false,
        )
        .await
        .unwrap();
        assert!(driver
            .write_called
            .load(std::sync::atomic::Ordering::Relaxed));
    }
}
