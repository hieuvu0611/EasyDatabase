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
pub(crate) mod sql_money;
pub(crate) mod sql_render;
pub(crate) mod sync_render;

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

    /// Stream values suitable for this engine's SQL literals. Engines may preserve
    /// native textual representations when their JSON representation is ambiguous.
    async fn stream_table_sql(
        &self,
        namespace: Option<&str>,
        table: &str,
        batch_size: usize,
        tx: &ChunkSender,
    ) -> Result<u64, AppError> {
        self.stream_table(namespace, table, batch_size, tx).await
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

    /// Whether Compare & Sync supports this driver.
    fn supports_compare(&self) -> bool {
        true
    }

    /// Whether `query` is safe to execute in read-only mode on this engine.
    fn is_read_only_query(&self, query: &str) -> bool {
        is_read_only_sql(query)
    }

    /// Split a multi-statement sync/backup script into executable statements for this engine.
    fn split_script_statements(&self, script: &str) -> Vec<String> {
        split_sql_statements(script)
    }

    /// Clear all rows/documents/entries in `table` within `namespace`.
    async fn clear_table_in(&self, namespace: Option<&str>, table: &str) -> Result<(), AppError> {
        let renderer = self
            .sql_renderer()
            .ok_or_else(|| AppError::new("clear_table_in is not supported for this engine"))?;
        let qualified = renderer.qualified_table(namespace, table);
        let sql = format!("DELETE FROM {qualified}");
        self.run_query_in(namespace, &sql).await.map(|_| ())
    }

    /// Drop `table`/collection/key within `namespace`.
    async fn drop_table_in(&self, namespace: Option<&str>, table: &str) -> Result<(), AppError> {
        let renderer = self
            .sql_renderer()
            .ok_or_else(|| AppError::new("drop_table_in is not supported for this engine"))?;
        let qualified = renderer.qualified_table(namespace, table);
        let sql = format!("DROP TABLE {qualified}");
        self.run_query_in(namespace, &sql).await.map(|_| ())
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

    /// Stream with cooperative cancellation and live table/row progress when supported.
    async fn backup_to_path_cancellable_with_progress_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
        _on_progress: &(dyn Fn(BackupProgress) + Send + Sync),
    ) -> Result<(), AppError> {
        self.backup_to_path_cancellable_in(namespace, output_path, cancellation)
            .await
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

    /// Replay a stream of statements from a bounded channel so multi-GB restores run in O(1) RAM.
    /// `on_progress` receives `(statements_executed, bytes_read)`.
    async fn execute_script_stream_in(
        &self,
        namespace: Option<&str>,
        mut statements: RestoreStatementRx,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<ScriptOutcome, AppError> {
        let mut outcome = ScriptOutcome::default();
        let mut index = 0usize;
        while let Some(stmt) = statements.recv().await {
            if crate::restore_cancellation::cancelled(cancellation) {
                return Ok(outcome.cancelled());
            }
            index += 1;
            if let Err(e) = self.run_query_in(namespace, &stmt.sql).await {
                let message = format!("Error at statement {index}: {e}");
                if !continue_on_error {
                    return Err(AppError::new(message));
                }
                outcome = outcome.with_error(message);
            }
            on_progress(index, stmt.bytes_read);
        }
        if !crate::restore_cancellation::begin_finish(cancellation) {
            return Ok(outcome.cancelled());
        }
        Ok(outcome)
    }

    /// Stream statements directly from `file_path` on a blocking thread with bounded backpressure.
    /// `on_progress` receives `(statements_executed, bytes_read)`.
    async fn restore_from_path_in(
        &self,
        namespace: Option<&str>,
        file_path: &std::path::Path,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<std::sync::Arc<crate::restore_cancellation::RestoreCancellation>>,
    ) -> Result<ScriptOutcome, AppError> {
        let (rx, producer) = spawn_backup_statement_stream(file_path, cancellation.clone())?;
        let outcome = self
            .execute_script_stream_in(
                namespace,
                rx,
                continue_on_error,
                on_progress,
                cancellation.as_deref(),
            )
            .await;
        join_backup_statement_stream(producer, outcome).await
    }
}

/// Bounded channel capacity between the blocking backup parser thread and the async DB writer.
pub const RESTORE_STREAM_CHANNEL_CAPACITY: usize = 64;

pub type RestoreStatementRx = tokio::sync::mpsc::Receiver<crate::backup_parser::ParsedStatement>;

/// Live backup progress reported while streaming tables/collections to disk.
#[derive(Debug, Clone)]
pub struct BackupProgress {
    pub table_index: usize,
    pub table_count: usize,
    pub table: String,
    pub rows: u64,
}

/// Spawn a blocking reader that streams parsed statements into a bounded channel.
pub(crate) fn spawn_backup_statement_stream(
    file_path: &std::path::Path,
    cancellation: Option<std::sync::Arc<crate::restore_cancellation::RestoreCancellation>>,
) -> Result<
    (
        RestoreStatementRx,
        tokio::task::JoinHandle<Result<(), AppError>>,
    ),
    AppError,
> {
    let file = std::fs::File::open(file_path)
        .map_err(|e| AppError::new(format!("Failed to open backup file: {e}")))?;
    let (tx, rx) = tokio::sync::mpsc::channel(RESTORE_STREAM_CHANNEL_CAPACITY);
    let handle = tokio::task::spawn_blocking(move || {
        let mut reader = crate::backup_parser::BackupStatementReader::new(
            std::io::BufReader::with_capacity(1 << 20, file),
        );
        while let Some(stmt) = reader
            .next_statement()
            .map_err(|e| AppError::new(format!("Failed to parse backup file: {e}")))?
        {
            if cancellation
                .as_deref()
                .is_some_and(crate::restore_cancellation::RestoreCancellation::is_cancelled)
            {
                break;
            }
            if tx.blocking_send(stmt).is_err() {
                break;
            }
        }
        Ok(())
    });
    Ok((rx, handle))
}

/// Join the blocking parser thread after the consumer finishes so read/parse errors never vanish.
pub(crate) async fn join_backup_statement_stream(
    producer: tokio::task::JoinHandle<Result<(), AppError>>,
    consumer_result: Result<ScriptOutcome, AppError>,
) -> Result<ScriptOutcome, AppError> {
    let producer_result = producer
        .await
        .map_err(|e| AppError::new(format!("Backup reader task failed: {e}")))
        .and_then(|res| res);
    match (consumer_result, producer_result) {
        (Err(err), _) => Err(err),
        (Ok(outcome), _) if outcome.cancelled => Ok(outcome),
        (Ok(_), Err(err)) => Err(err),
        (Ok(outcome), Ok(())) => Ok(outcome),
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

mod query_analysis;
pub use self::query_analysis::*;
mod connect_factory;
pub use self::connect_factory::*;

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
#[path = "mod_tests.rs"]
mod tests;
