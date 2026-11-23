use async_trait::async_trait;
use futures_util::StreamExt;
use serde_json::{json, Value};
use sqlx::{Column, Connection, Executor, Row, TypeInfo};
use std::sync::Arc;

#[cfg(test)]
#[path = "mysql_cancellation_tests.rs"]
mod cancellation_tests;

use super::catalog::{group_catalog_rows, CatalogRow, CATALOG_ROW_LIMIT};
use crate::drivers::export_stream::{ChunkSender, RecordBatcher};
use crate::drivers::{apply_server_limit, is_select, split_sql_statements, Driver, ScriptOutcome};
use crate::error::AppError;
use crate::model::{
    BatchEditInput, CatalogEntry, ColumnInfo, ForeignKeyInfo, IndexInfo, QueryResult,
    RefactorPreview, SchemaInfo, StatementLog, TableInfo, TableSchemaInfo,
};

#[path = "mysql_helpers.rs"]
mod mysql_helpers;
pub(crate) use self::mysql_helpers::*;
#[path = "mysql_exec.rs"]
mod mysql_exec;
#[allow(unused_imports)]
use self::mysql_exec::*;
#[path = "mysql_write.rs"]
mod mysql_write;

pub struct MysqlDriver {
    pub pool: sqlx::MySqlPool,
    pub active_database: std::sync::RwLock<Option<String>>,
}

impl MysqlDriver {
    #[must_use]
    pub fn new(pool: sqlx::MySqlPool) -> Self {
        Self {
            pool,
            active_database: std::sync::RwLock::new(None),
        }
    }
}

#[async_trait]
impl Driver for MysqlDriver {
    fn current_namespace(&self) -> Option<String> {
        self.effective_database(None)
    }

    fn supports_mcp_write_approval(&self) -> bool {
        self.current_namespace().is_some()
    }

    fn supports_query_cancellation(&self, _sql: &str, _read_only: bool) -> bool {
        true
    }

    fn query_cancellation_is_cooperative(&self) -> bool {
        true
    }

    async fn run_cancellable_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
        read_only: bool,
        mut cancel: tokio::sync::watch::Receiver<bool>,
        _report_error: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<QueryResult, AppError> {
        if *cancel.borrow() {
            return Err(AppError::new("Query stopped before execution."));
        }
        let statements = split_sql_statements(sql);
        if statements.is_empty() {
            return self
                .run_statements_checked_in(namespace, sql, read_only)
                .await;
        }
        let mut conn = tokio::select! {
            result = self.pool.acquire() => result?,
            _ = cancel.changed() => return Err(AppError::new("Query stopped before execution.")),
        };
        if let Some(db) = self.effective_database(namespace) {
            select_schema_on_connection(&mut conn, &db).await?;
        }
        if !read_only {
            return run_statements(&mut conn, statements, Some(cancel)).await;
        }
        let mut tx = conn.begin_with("START TRANSACTION READ ONLY").await?;
        let result = run_statements(&mut tx, statements, Some(cancel)).await;
        tx.rollback().await?;
        result
    }

    async fn execute_schema_script_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<(), AppError> {
        let statements = crate::drivers::schema_script_statements(sql)?;
        let database = self.schema_script_database(namespace)?;
        let mut conn = self.script_connection().await?;
        select_schema_on_connection(&mut conn, &database).await?;
        for (index, statement) in statements.iter().enumerate() {
            if let Err(error) = sqlx::query(statement).execute(&mut conn).await {
                return Err(AppError::new(format!(
                    "Schema statement {}/{} failed: {}. MySQL DDL may commit implicitly; earlier changes may have been applied.",
                    index + 1, statements.len(), error
                )));
            }
        }
        conn.close().await?;
        Ok(())
    }
    fn sql_renderer(&self) -> Option<Arc<dyn crate::drivers::export_stream::SqlRenderer>> {
        Some(Arc::new(crate::drivers::sql_render::MysqlRenderer))
    }

    async fn ping(&self) -> Result<(), AppError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>, AppError> {
        let schemas = self.list_schemas().await?;
        Ok(schemas.into_iter().map(|s| s.name).collect())
    }

    async fn set_database(&self, db: &str) -> Result<(), AppError> {
        let trimmed = db.trim();
        if trimmed.is_empty() {
            return Err(AppError::new("Database name cannot be empty"));
        }
        let mut conn = self.pool.acquire().await?;
        select_schema_on_connection(&mut conn, trimmed).await?;
        self.set_active_database(trimmed);
        Ok(())
    }

    async fn stream_table(
        &self,
        namespace: Option<&str>,
        table: &str,
        batch_size: usize,
        tx: &ChunkSender,
    ) -> Result<u64, AppError> {
        let qualified = self.qualified_table_in(table, namespace);
        let sql = format!("SELECT * FROM {qualified}");
        // A dedicated connection outside the pool: the per-query timeout can be lifted
        // for long exports without leaking into pooled connections, and dropping it on
        // cancel closes the socket (server aborts) instead of draining unread rows.
        let mut conn = self.pool.acquire().await?.detach();
        // MariaDB has no `max_execution_time` (it uses `max_statement_time`), so a
        // failure here must not abort the export; the query just keeps its limit.
        if let Err(e) = sqlx::query("SET SESSION max_execution_time = 0")
            .execute(&mut conn)
            .await
        {
            eprintln!("[export] could not lift max_execution_time: {e}");
        }
        let describe = (&mut conn).describe(&sql).await?;
        let columns: Vec<Arc<str>> = describe
            .columns()
            .iter()
            .map(|c| Arc::from(c.name()))
            .collect();
        let decoders: Vec<MySqlColumnType> = describe
            .columns()
            .iter()
            .map(|c| classify_mysql_type(c.type_info().name()))
            .collect();

        let mut batcher = RecordBatcher::new(tx, batch_size);
        batcher.send_columns(columns.clone()).await?;
        let mut stream = sqlx::query(&sql).fetch(&mut conn);
        while let Some(row) = stream.next().await {
            let row = row?;
            let record = columns
                .iter()
                .zip(&decoders)
                .enumerate()
                .map(|(i, (col, decoder))| (col.clone(), decode_mysql_cell(&row, i, *decoder)))
                .collect();
            batcher.push(record).await?;
        }
        drop(stream);
        let sent = batcher.finish().await?;
        sqlx::Connection::close(conn).await?;
        Ok(sent)
    }

    async fn count_rows(&self, table: &str) -> Result<u64, AppError> {
        self.count_rows_in(None, table).await
    }

    async fn count_rows_in(&self, namespace: Option<&str>, table: &str) -> Result<u64, AppError> {
        let (db_name, table_clean) = self.resolve_table_in(table, namespace);

        let est_row = sqlx::query(
            "SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ?",
        )
        .bind(db_name.as_deref())
        .bind(table_clean)
        .fetch_one(&self.pool)
        .await;

        if let Ok(row) = est_row {
            if let Ok(Some(rows)) = row_opt_u64(&row, 0) {
                if rows > 5000 {
                    return Ok(rows);
                }
            }
        }

        let table_quoted = self.qualified_table_in(table, namespace);
        let row = sqlx::query(&format!("SELECT COUNT(*) FROM {table_quoted}"))
            .fetch_one(&self.pool)
            .await?;
        let count = row_i64(&row, 0)?;
        Ok(count.max(0) as u64)
    }

    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
        // MySQL: schemas = databases. Return all databases, excluding system ones.
        let rows = sqlx::query(
            "SELECT schema_name FROM information_schema.schemata \
             WHERE schema_name NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys') \
             ORDER BY schema_name",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                Ok(SchemaInfo {
                    name: row_string(&row, 0)?,
                })
            })
            .collect()
    }

    async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
        self.list_tables_in(None).await
    }

    async fn list_tables_in(&self, namespace: Option<&str>) -> Result<Vec<TableInfo>, AppError> {
        let sql = match self.effective_database(namespace) {
            Some(db) => format!("SHOW TABLES FROM {}", quote_ident(&db)),
            None => "SHOW TABLES".to_string(),
        };
        let rows = sqlx::query(&sql).fetch_all(&self.pool).await?;
        rows.into_iter()
            .map(|row| {
                Ok(TableInfo {
                    name: row_string(&row, 0)?,
                })
            })
            .collect()
    }

    async fn list_catalog(&self) -> Result<Vec<CatalogEntry>, AppError> {
        // Flat namespace: the Explorer shows MySQL tables of the connected DB only.
        let effective_db = self.effective_database(None);
        let rows = sqlx::query(
            "SELECT t.table_name, t.table_type, c.column_name \
             FROM information_schema.tables t \
             LEFT JOIN information_schema.columns c \
               ON c.table_schema = t.table_schema AND c.table_name = t.table_name \
             WHERE t.table_schema = COALESCE(?, DATABASE()) \
             ORDER BY t.table_name, c.ordinal_position \
             LIMIT ?",
        )
        .bind(effective_db.as_deref())
        .bind(CATALOG_ROW_LIMIT)
        .fetch_all(&self.pool)
        .await?;
        let catalog_rows: Result<Vec<CatalogRow>, AppError> = rows
            .into_iter()
            .map(|row| {
                Ok(CatalogRow {
                    namespace: None,
                    table: row_string(&row, 0)?,
                    table_type: row_string(&row, 1)?,
                    column: row_opt_string(&row, 2)?,
                })
            })
            .collect();
        Ok(group_catalog_rows(catalog_rows?))
    }

    async fn describe_table(&self, table: &str) -> Result<Vec<ColumnInfo>, AppError> {
        self.describe_table_in(None, table).await
    }

    async fn describe_table_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ColumnInfo>, AppError> {
        let (db, table_clean) = self.resolve_table_in(table, namespace);
        let mut conn = self.pool.acquire().await?;
        describe_table_on_connection_in(&mut conn, db.as_deref(), table_clean).await
    }

    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
        self.describe_schema_in(None).await
    }

    async fn describe_schema_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<Vec<TableSchemaInfo>, AppError> {
        let effective_db = self.effective_database(namespace);
        let rows = sqlx::query(
            "SELECT c.TABLE_NAME, c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE, c.COLUMN_KEY \
             FROM information_schema.COLUMNS c \
             JOIN information_schema.TABLES t \
               ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME \
             WHERE c.TABLE_SCHEMA = COALESCE(?, DATABASE()) \
               AND t.TABLE_TYPE = 'BASE TABLE' \
             ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION",
        )
        .bind(effective_db.as_deref())
        .fetch_all(&self.pool)
        .await?;

        let mut map: std::collections::BTreeMap<String, Vec<ColumnInfo>> =
            std::collections::BTreeMap::new();
        for row in rows {
            let table_name = row_string(&row, 0)?;
            let col_name = row_string(&row, 1)?;
            let data_type = row_string(&row, 2)?;
            let nullable = row_string(&row, 3)?;
            let key = row_string(&row, 4)?;
            map.entry(table_name).or_default().push(ColumnInfo {
                name: col_name,
                data_type,
                nullable: nullable.eq_ignore_ascii_case("YES"),
                is_pk: key.eq_ignore_ascii_case("PRI"),
            });
        }

        // `EXPRESSION` (functional key parts) exists only on MySQL 8.0.13+; fall back without it.
        let idx_rows = match sqlx::query(&mysql_index_query("CONCAT('(', s.EXPRESSION, ')')"))
            .bind(effective_db.as_deref())
            .fetch_all(&self.pool)
            .await
        {
            Ok(rows) => rows,
            Err(_) => {
                sqlx::query(&mysql_index_query("'(expression)'"))
                    .bind(effective_db.as_deref())
                    .fetch_all(&self.pool)
                    .await?
            }
        };

        let mut index_map: std::collections::HashMap<String, Vec<IndexInfo>> =
            std::collections::HashMap::new();
        for row in idx_rows {
            let table_name = row_string(&row, 0)?;
            let name = row_string(&row, 1)?;
            let columns = row_string(&row, 2)?;
            let non_unique = row_i64(&row, 3)?;
            let index_type = row_string(&row, 4)?.to_ascii_lowercase();
            index_map.entry(table_name).or_default().push(IndexInfo {
                name,
                columns,
                is_unique: non_unique == 0,
                index_type,
                definition: None,
            });
        }

        let mut fk_map = self.list_all_foreign_keys_in(namespace).await?;

        Ok(map
            .into_iter()
            .map(|(table_name, columns)| {
                let indexes = index_map.remove(&table_name).unwrap_or_default();
                let mut foreign_keys = fk_map.remove(&table_name).unwrap_or_default();
                foreign_keys.sort_by(|a, b| a.name.cmp(&b.name));
                TableSchemaInfo {
                    table_name,
                    columns,
                    indexes,
                    foreign_keys,
                }
            })
            .collect())
    }

    async fn get_refactor_preview(
        &self,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        self.get_refactor_preview_in(None, table, column, new_name)
            .await
    }

    async fn get_refactor_preview_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        let database = self.schema_script_database(namespace)?;
        let search = format!("%{}%", column.unwrap_or(table));
        let views: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA NOT IN ('mysql', 'sys', 'information_schema', 'performance_schema') AND (VIEW_DEFINITION IS NULL OR VIEW_DEFINITION = '' OR REPLACE(VIEW_DEFINITION, '``', '`') LIKE ?)"
        ).bind(&search).fetch_one(&self.pool).await?;
        let routines: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA NOT IN ('mysql', 'sys', 'information_schema', 'performance_schema') AND (ROUTINE_DEFINITION IS NULL OR ROUTINE_DEFINITION = '' OR REPLACE(ROUTINE_DEFINITION, '``', '`') LIKE ?)"
        ).bind(&search).fetch_one(&self.pool).await?;
        if views.0 > 0 || routines.0 > 0 {
            return Err(AppError::new("Cannot safely refactor this MySQL object: dependent views or routines may require manual updates."));
        }
        let qualified = format!("{}.{}", quote_ident(&database), quote_ident(table));
        let generated_ddl = match column {
            Some(col) => format!(
                "ALTER TABLE {} RENAME COLUMN {} TO {};",
                qualified,
                quote_ident(col),
                quote_ident(new_name)
            ),
            None => {
                let target = format!("{}.{}", quote_ident(&database), quote_ident(new_name));
                format!("RENAME TABLE {} TO {};", qualified, target)
            }
        };
        Ok(RefactorPreview {
            dependencies: Vec::new(),
            generated_ddl,
        })
    }

    async fn list_indexes(&self, table: &str) -> Result<Vec<IndexInfo>, AppError> {
        self.list_indexes_in(None, table).await
    }

    async fn list_indexes_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<IndexInfo>, AppError> {
        let (db, table_clean) = self.resolve_table_in(table, namespace);
        let rows = sqlx::query(
            "SELECT INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ', '), \
             MIN(NON_UNIQUE) \
             FROM information_schema.STATISTICS \
             WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ? \
             GROUP BY INDEX_NAME",
        )
        .bind(db.as_deref())
        .bind(table_clean)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                let name = row_string(&row, 0)?;
                let columns = row_string(&row, 1)?;
                let non_unique = row_i64(&row, 2)?;
                Ok(IndexInfo {
                    is_unique: non_unique == 0,
                    index_type: if name == "PRIMARY" {
                        "primary".to_string()
                    } else {
                        "btree".to_string()
                    },
                    name,
                    columns,
                    definition: None,
                })
            })
            .collect()
    }

    async fn list_foreign_keys(&self, table: &str) -> Result<Vec<ForeignKeyInfo>, AppError> {
        self.list_foreign_keys_in(None, table).await
    }

    async fn list_foreign_keys_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, AppError> {
        let (db, table_clean) = self.resolve_table_in(table, namespace);
        let rows = sqlx::query(
            "SELECT
                kcu.CONSTRAINT_NAME,
                GROUP_CONCAT(kcu.COLUMN_NAME ORDER BY kcu.ORDINAL_POSITION SEPARATOR ','),
                kcu.REFERENCED_TABLE_NAME,
                GROUP_CONCAT(kcu.REFERENCED_COLUMN_NAME ORDER BY kcu.ORDINAL_POSITION SEPARATOR ','),
                rc.UPDATE_RULE,
                rc.DELETE_RULE
             FROM information_schema.KEY_COLUMN_USAGE kcu
             LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
               ON rc.CONSTRAINT_SCHEMA = kcu.TABLE_SCHEMA
              AND rc.TABLE_NAME = kcu.TABLE_NAME
              AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
             WHERE kcu.TABLE_SCHEMA = COALESCE(?, DATABASE()) AND kcu.TABLE_NAME = ? AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
             GROUP BY kcu.CONSTRAINT_NAME, kcu.REFERENCED_TABLE_NAME, rc.UPDATE_RULE, rc.DELETE_RULE",
        )
        .bind(db.as_deref())
        .bind(table_clean)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| {
                Ok(ForeignKeyInfo {
                    name: row_string(&row, 0)?,
                    columns: row_string(&row, 1)?,
                    referenced_table: row_string(&row, 2)?,
                    referenced_columns: row_string(&row, 3)?,
                    on_update: row_opt_string(&row, 4)?,
                    on_delete: row_opt_string(&row, 5)?,
                })
            })
            .collect()
    }

    async fn list_all_foreign_keys(
        &self,
    ) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
        self.list_all_foreign_keys_in(None).await
    }

    async fn list_all_foreign_keys_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
        let effective_db = self.effective_database(namespace);
        let rows = sqlx::query(
            "SELECT
                kcu.TABLE_NAME,
                kcu.CONSTRAINT_NAME,
                GROUP_CONCAT(kcu.COLUMN_NAME ORDER BY kcu.ORDINAL_POSITION SEPARATOR ','),
                kcu.REFERENCED_TABLE_NAME,
                GROUP_CONCAT(kcu.REFERENCED_COLUMN_NAME ORDER BY kcu.ORDINAL_POSITION SEPARATOR ','),
                rc.UPDATE_RULE,
                rc.DELETE_RULE
             FROM information_schema.KEY_COLUMN_USAGE kcu
             LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
               ON rc.CONSTRAINT_SCHEMA = kcu.TABLE_SCHEMA
              AND rc.TABLE_NAME = kcu.TABLE_NAME
              AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
             WHERE kcu.TABLE_SCHEMA = COALESCE(?, DATABASE()) AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
             GROUP BY kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.REFERENCED_TABLE_NAME, rc.UPDATE_RULE, rc.DELETE_RULE",
        )
        .bind(effective_db.as_deref())
        .fetch_all(&self.pool)
        .await?;

        let mut map: std::collections::HashMap<String, Vec<ForeignKeyInfo>> =
            std::collections::HashMap::new();
        for row in rows {
            let table_name = row_string(&row, 0)?;
            let fk = ForeignKeyInfo {
                name: row_string(&row, 1)?,
                columns: row_string(&row, 2)?,
                referenced_table: row_string(&row, 3)?,
                referenced_columns: row_string(&row, 4)?,
                on_update: row_opt_string(&row, 5)?,
                on_delete: row_opt_string(&row, 6)?,
            };
            map.entry(table_name).or_default().push(fk);
        }
        Ok(map)
    }

    fn explain_statement(&self, sql: &str, analyze: bool) -> String {
        if analyze {
            format!("EXPLAIN ANALYZE {sql}")
        } else {
            format!("EXPLAIN FORMAT=JSON {sql}")
        }
    }

    async fn fetch_rows_by_pk(
        &self,
        table: &str,
        pk_column: &str,
        pk_values: &[Value],
    ) -> Result<QueryResult, AppError> {
        self.fetch_rows_by_pk_in(None, table, pk_column, pk_values)
            .await
    }

    async fn fetch_rows_by_pk_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        pk_column: &str,
        pk_values: &[Value],
    ) -> Result<QueryResult, AppError> {
        crate::drivers::row_identity::validate_single_primary_key(
            table,
            &self.describe_table_in(namespace, table).await?,
            [pk_column],
        )?;
        let sql = crate::drivers::render_select_from(
            &crate::drivers::sql_render::MysqlRenderer,
            &self.qualified_table_in(table, namespace),
            pk_column,
            pk_values,
        );
        self.run_read_only_query_in(namespace, &sql).await
    }

    async fn run_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_query_in(None, sql).await
    }

    async fn run_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_statements_checked_in(namespace, sql, false).await
    }

    async fn run_read_only_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_read_only_query_in(None, sql).await
    }

    async fn run_read_only_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_statements_checked_in(namespace, sql, true).await
    }

    async fn insert_row(
        &self,
        input: crate::model::InsertRowInput,
    ) -> Result<QueryResult, AppError> {
        self.driver_insert_row(input).await
    }

    async fn update_row(
        &self,
        input: crate::model::UpdateRowInput,
    ) -> Result<QueryResult, AppError> {
        self.driver_update_row(input).await
    }

    async fn delete_row(
        &self,
        input: crate::model::DeleteRowInput,
    ) -> Result<QueryResult, AppError> {
        self.driver_delete_row(input).await
    }

    async fn apply_batch_edits(&self, input: BatchEditInput) -> Result<QueryResult, AppError> {
        self.driver_apply_batch_edits(input).await
    }

    async fn bulk_insert(
        &self,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        self.driver_bulk_insert(table, columns, rows).await
    }

    async fn bulk_insert_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        self.driver_bulk_insert_in(namespace, table, columns, rows)
            .await
    }

    async fn generate_logical_dump(&self) -> Result<String, AppError> {
        self.generate_logical_dump_in(None).await
    }

    async fn generate_logical_dump_in(&self, namespace: Option<&str>) -> Result<String, AppError> {
        self.driver_generate_logical_dump_in(namespace).await
    }

    async fn backup_to_path(&self, output_path: &std::path::Path) -> Result<(), AppError> {
        self.driver_backup_to_path(output_path).await
    }

    async fn backup_to_path_cancellable_in(
        &self,
        _namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
    ) -> Result<(), AppError> {
        self.driver_backup_to_path_cancellable_in(_namespace, output_path, cancellation)
            .await
    }

    async fn backup_to_path_cancellable_with_progress_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
        on_progress: &(dyn Fn(crate::drivers::BackupProgress) + Send + Sync),
    ) -> Result<(), AppError> {
        self.driver_backup_to_path_cancellable_with_progress_in(
            namespace,
            output_path,
            cancellation,
            on_progress,
        )
        .await
    }

    async fn execute_script(
        &self,
        statements: &[String],
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize) + Send + Sync),
    ) -> Result<ScriptOutcome, AppError> {
        self.driver_execute_script(statements, continue_on_error, on_progress)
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
        self.driver_execute_script_in(
            namespace,
            statements,
            continue_on_error,
            on_progress,
            cancellation,
        )
        .await
    }

    async fn execute_script_stream_in(
        &self,
        namespace: Option<&str>,
        statements: crate::drivers::RestoreStatementRx,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<ScriptOutcome, AppError> {
        self.driver_execute_script_stream_in(
            namespace,
            statements,
            continue_on_error,
            on_progress,
            cancellation,
        )
        .await
    }
}
