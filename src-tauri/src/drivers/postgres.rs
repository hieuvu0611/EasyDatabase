#![allow(clippy::unwrap_used)]
#[cfg(test)]
#[path = "postgres_cancellation_tests.rs"]
mod cancellation_tests;
use async_trait::async_trait;
use futures_util::StreamExt;
use serde_json::{json, Value};
use sqlx::{Column, Connection, Executor, Row, TypeInfo};

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Arc;

use super::catalog::{group_catalog_rows, CatalogRow, CATALOG_ROW_LIMIT};
use crate::drivers::export_stream::{ChunkSender, RecordBatcher};
use crate::drivers::{
    apply_server_limit, is_select, postgres_backup, split_sql_statements, Driver, ScriptOutcome,
};
use crate::error::AppError;
use crate::model::{
    BatchEditInput, CatalogEntry, ColumnInfo, DependencyInfo, ForeignKeyInfo, IndexInfo,
    QueryResult, RefactorPreview, SchemaInfo, StatementLog, TableInfo, TableSchemaInfo,
};

#[path = "postgres_decode.rs"]
mod postgres_decode;
#[path = "postgres_money_value.rs"]
mod postgres_money_value;
#[path = "postgres_nested_transfer.rs"]
mod postgres_nested_transfer;
#[path = "postgres_typed_value.rs"]
mod postgres_typed_value;
#[path = "postgres_types.rs"]
mod postgres_types;
#[path = "postgres_write_types.rs"]
mod postgres_write_types;
use self::postgres_decode::money_scale;
use self::postgres_types::*;
use self::postgres_write_types::{
    bind_write_value, validate_identity_values, validate_write_columns, validate_write_values,
    write_param,
};
#[path = "postgres_exec.rs"]
mod postgres_exec;
#[allow(unused_imports)]
use self::postgres_exec::*;
#[path = "postgres_schema.rs"]
mod postgres_schema;
#[path = "postgres_transfer.rs"]
mod postgres_transfer;
#[path = "postgres_write.rs"]
mod postgres_write;

pub struct PostgresDriver {
    pub pool: sqlx::PgPool,
    pub schema: std::sync::RwLock<String>,
    pub type_cache: std::sync::RwLock<HashMap<String, HashMap<String, String>>>,
}

#[async_trait]
impl Driver for PostgresDriver {
    fn supports_mcp_write_approval(&self) -> bool {
        true
    }
    fn sql_renderer(&self) -> Option<Arc<dyn crate::drivers::export_stream::SqlRenderer>> {
        Some(Arc::new(crate::drivers::sql_render::PgRenderer))
    }

    fn current_namespace(&self) -> Option<String> {
        Some(self.schema.read().unwrap().clone())
    }

    async fn fetch_table_for_compare(
        &self,
        table: &str,
        pk_cols: &[String],
        limit: usize,
    ) -> Result<QueryResult, AppError> {
        self.fetch_table_for_transfer_compare(table, pk_cols, limit)
            .await
    }

    async fn stream_table_sql(
        &self,
        namespace: Option<&str>,
        table: &str,
        batch_size: usize,
        tx: &ChunkSender,
    ) -> Result<u64, AppError> {
        self.stream_table_for_sql(namespace, table, batch_size, tx)
            .await
    }

    async fn ping(&self) -> Result<(), AppError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    async fn set_database(&self, schema: &str) -> Result<(), AppError> {
        *self.schema.write().unwrap() = schema.to_string();
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>, AppError> {
        // Map PostgreSQL schemas into list_databases so that they appear as databases
        // in the frontend tree hierarchy.
        let schemas = self.list_schemas().await?;
        Ok(schemas.into_iter().map(|s| s.name).collect())
    }

    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
        let rows = sqlx::query_as::<_, (String,)>(
            "SELECT schema_name FROM information_schema.schemata \
             WHERE schema_name NOT IN ('information_schema', 'pg_catalog', 'pg_toast') \
             ORDER BY schema_name",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(name,)| SchemaInfo { name })
            .collect())
    }

    async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
        self.list_tables_in(None).await
    }

    async fn list_tables_in(&self, namespace: Option<&str>) -> Result<Vec<TableInfo>, AppError> {
        let schema = self.effective_schema(namespace);
        let rows = sqlx::query_as::<_, (String,)>(
            "SELECT table_name FROM information_schema.tables \
             WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW', 'FOREIGN TABLE') \
             ORDER BY table_name",
        )
        .bind(schema)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(|(name,)| TableInfo { name }).collect())
    }

    async fn list_catalog(&self) -> Result<Vec<CatalogEntry>, AppError> {
        let rows = sqlx::query_as::<_, (String, String, String, Option<String>)>(
            "SELECT t.table_schema, t.table_name, t.table_type, c.column_name \
             FROM information_schema.tables t \
             LEFT JOIN information_schema.columns c \
               ON c.table_schema = t.table_schema AND c.table_name = t.table_name \
             WHERE t.table_schema NOT IN ('information_schema', 'pg_catalog', 'pg_toast') \
               AND t.table_type IN ('BASE TABLE', 'VIEW', 'FOREIGN TABLE') \
             ORDER BY t.table_schema, t.table_name, c.ordinal_position \
             LIMIT $1",
        )
        .bind(CATALOG_ROW_LIMIT)
        .fetch_all(&self.pool)
        .await?;
        Ok(group_catalog_rows(rows.into_iter().map(
            |(schema, table, table_type, column)| CatalogRow {
                namespace: Some(schema),
                table,
                table_type,
                column,
            },
        )))
    }

    async fn describe_table(&self, table: &str) -> Result<Vec<ColumnInfo>, AppError> {
        self.describe_table_in(None, table).await
    }

    async fn describe_table_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ColumnInfo>, AppError> {
        let explicit_namespace = namespace.map(str::trim).filter(|s| !s.is_empty());
        let (schema, table_clean) = self.resolve_table_in(table, explicit_namespace);
        if explicit_namespace.is_some() {
            return self.describe_exact_table(&schema, table_clean).await;
        }
        let rows = sqlx::query_as::<_, (String, String, String, bool)>(
            "SELECT c.column_name, \
             CASE WHEN c.data_type = 'USER-DEFINED' THEN c.udt_name ELSE c.data_type END AS data_type, \
             c.is_nullable, \
             (pk.column_name IS NOT NULL) AS is_pk \
             FROM information_schema.columns c \
             LEFT JOIN ( \
                 SELECT kcu.column_name \
                 FROM information_schema.table_constraints tc \
                 JOIN information_schema.key_column_usage kcu \
                     ON tc.constraint_name = kcu.constraint_name \
                     AND tc.table_schema  = kcu.table_schema \
                     AND tc.table_name    = kcu.table_name \
                 WHERE tc.constraint_type = 'PRIMARY KEY' \
                     AND tc.table_schema  = $1 \
                     AND tc.table_name    = $2 \
             ) pk ON c.column_name = pk.column_name \
             WHERE c.table_schema = $1 AND c.table_name = $2 \
             ORDER BY c.ordinal_position",
        )
        .bind(&schema)
        .bind(table_clean)
        .fetch_all(&self.pool)
        .await?;

        let rows = if rows.is_empty() {
            let fallback_rows = sqlx::query_as::<_, (String, String, String, String, bool)>(
                "SELECT c.table_schema, c.column_name, \
                 CASE WHEN c.data_type = 'USER-DEFINED' THEN c.udt_name ELSE c.data_type END AS data_type, \
                 c.is_nullable, \
                 (pk.column_name IS NOT NULL) AS is_pk \
                 FROM information_schema.columns c \
                 LEFT JOIN ( \
                     SELECT kcu.table_schema, kcu.column_name \
                     FROM information_schema.table_constraints tc \
                     JOIN information_schema.key_column_usage kcu \
                         ON tc.constraint_name = kcu.constraint_name \
                         AND tc.table_schema  = kcu.table_schema \
                         AND tc.table_name    = kcu.table_name \
                     WHERE tc.constraint_type = 'PRIMARY KEY' \
                         AND tc.table_name    = $1 \
                 ) pk ON c.table_schema = pk.table_schema AND c.column_name = pk.column_name \
                 WHERE c.table_name = $1 \
                 ORDER BY CASE WHEN c.table_schema = 'public' THEN 0 ELSE 1 END, c.table_schema, c.ordinal_position",
            )
            .bind(table_clean)
            .fetch_all(&self.pool)
            .await?;

            if let Some(first) = fallback_rows.first() {
                let found_schema = first.0.clone();
                fallback_rows
                    .into_iter()
                    .filter(|r| r.0 == found_schema)
                    .map(|(_, name, data_type, nullable, is_pk)| (name, data_type, nullable, is_pk))
                    .collect()
            } else {
                vec![]
            }
        } else {
            rows
        };

        Ok(rows
            .into_iter()
            .map(|(name, data_type, nullable, is_pk)| ColumnInfo {
                name,
                data_type,
                nullable: nullable == "YES",
                is_pk,
            })
            .collect())
    }

    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
        self.describe_schema_in(None).await
    }

    async fn describe_schema_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<Vec<TableSchemaInfo>, AppError> {
        self.driver_describe_schema_in(namespace).await
    }

    async fn get_refactor_preview(
        &self,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        self.driver_get_refactor_preview(table, column, new_name)
            .await
    }

    async fn get_refactor_preview_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        self.driver_get_refactor_preview_in(namespace, table, column, new_name)
            .await
    }

    async fn list_indexes(&self, table: &str) -> Result<Vec<IndexInfo>, AppError> {
        self.driver_list_indexes(table).await
    }

    async fn list_indexes_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<IndexInfo>, AppError> {
        self.driver_list_indexes_in(namespace, table).await
    }

    async fn list_foreign_keys(&self, table: &str) -> Result<Vec<ForeignKeyInfo>, AppError> {
        self.driver_list_foreign_keys(table).await
    }

    async fn list_foreign_keys_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, AppError> {
        self.driver_list_foreign_keys_in(namespace, table).await
    }

    async fn list_all_foreign_keys(
        &self,
    ) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
        self.driver_list_all_foreign_keys().await
    }

    async fn list_all_foreign_keys_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
        self.driver_list_all_foreign_keys_in(namespace).await
    }

    async fn stream_table(
        &self,
        namespace: Option<&str>,
        table: &str,
        batch_size: usize,
        tx: &ChunkSender,
    ) -> Result<u64, AppError> {
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let sql = format!(
            "SELECT * FROM {}.{}",
            postgres_backup::quote_ident(&schema),
            postgres_backup::quote_ident(table_clean)
        );
        // A dedicated connection outside the pool: the per-query timeout can be lifted
        // for long exports without leaking into pooled connections, and dropping it on
        // cancel closes the socket (server aborts) instead of draining unread rows.
        let mut conn = self.pool.acquire().await?.detach();
        sqlx::query("SET statement_timeout = 0")
            .execute(&mut conn)
            .await?;
        let describe = (&mut conn).describe(&sql).await?;
        postgres_money_value::reject_opaque_money(
            &mut conn,
            describe.columns().iter().map(|column| column.type_info()),
        )
        .await?;
        let columns: Vec<Arc<str>> = describe
            .columns()
            .iter()
            .map(|c| Arc::from(c.name()))
            .collect();
        let decoders: Vec<PgColumnType> = describe
            .columns()
            .iter()
            .map(|c| classify_pg_type(c.type_info().name()))
            .collect();

        let has_money = describe
            .columns()
            .iter()
            .any(|c| postgres_money_value::contains_money(c.type_info()));
        let money_scale = if has_money {
            Some(money_scale(&mut conn).await?)
        } else {
            None
        };

        let mut batcher = RecordBatcher::new(tx, batch_size);
        batcher.send_columns(columns.clone()).await?;
        let mut stream = sqlx::query(&sql).fetch(&mut conn);
        while let Some(row) = stream.next().await {
            let row = row?;
            let record = columns
                .iter()
                .zip(&decoders)
                .enumerate()
                .map(|(i, (col, decoder))| {
                    let value = match money_scale {
                        Some(scale)
                            if postgres_money_value::contains_money(
                                row.columns()[i].type_info(),
                            ) =>
                        {
                            let bytes = postgres_typed_value::capture(&row, i)?;
                            postgres_typed_value::decode(
                                bytes.as_deref(),
                                row.columns()[i].type_info(),
                                scale,
                            )?
                        }
                        _ => decode_pg_cell(&row, i, *decoder),
                    };
                    Ok((col.clone(), value))
                })
                .collect::<Result<_, AppError>>()?;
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
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let estimate_query = "SELECT reltuples::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2";
        let estimate_res: Result<(i64,), _> = sqlx::query_as(estimate_query)
            .bind(&schema)
            .bind(table_clean)
            .fetch_one(&self.pool)
            .await;
        if let Ok((reltuples,)) = estimate_res {
            if reltuples > 5000 {
                return Ok(reltuples.max(0) as u64);
            }
        }

        let quoted = format!(
            "\"{}\".\"{}\"",
            schema.replace('"', "\"\""),
            table_clean.replace('"', "\"\"")
        );
        let (count,): (i64,) = sqlx::query_as(&format!("SELECT COUNT(*) FROM {quoted}"))
            .fetch_one(&self.pool)
            .await?;
        Ok(count.max(0) as u64)
    }

    fn explain_statement(&self, sql: &str, analyze: bool) -> String {
        if analyze {
            format!("EXPLAIN (ANALYZE, COSTS, VERBOSE, BUFFERS, FORMAT JSON) {sql}")
        } else {
            format!("EXPLAIN (COSTS, VERBOSE, FORMAT JSON) {sql}")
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
        let sql = crate::drivers::render_select_from(
            &crate::drivers::sql_render::PgRenderer,
            &self.qualified_table_sql_in(table, namespace),
            pk_column,
            pk_values,
        );
        self.run_read_only_query_in(namespace, &sql).await
    }

    async fn run_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_query_in(None, sql).await
    }

    fn supports_query_cancellation(&self, _sql: &str, _read_only: bool) -> bool {
        true
    }

    async fn run_cancellable_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
        read_only: bool,
        mut cancel: tokio::sync::watch::Receiver<bool>,
        report_error: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<QueryResult, AppError> {
        let statements = split_sql_statements(sql);
        if statements.is_empty() {
            return if read_only {
                self.run_read_only_query_in(namespace, sql).await
            } else {
                self.run_query_in(namespace, sql).await
            };
        }
        if *cancel.borrow() {
            return Err(AppError::new("Query stopped before execution."));
        }
        let mut conn = tokio::select! {
            result = self.pool.acquire() => result?,
            _ = cancel.changed() => return Err(AppError::new("Query stopped before execution.")),
        };
        let token = conn.cancel_token((*self.pool.connect_options()).clone());
        let schema = self.effective_schema(namespace);
        let (result, stopped) = if read_only {
            let mut tx = conn.begin_with("BEGIN READ ONLY").await?;
            if let Some(set_sql) = Self::search_path_set_sql(&schema) {
                sqlx::query(&set_sql).execute(&mut *tx).await?;
            }
            let outcome =
                run_cancellable_statements(&mut tx, statements, &mut cancel, token, &report_error)
                    .await;
            if outcome.1 || *cancel.borrow() {
                // A late CancelRequest must never reach a connection returned to the pool.
                drop(tx);
                conn.close().await?;
                return outcome.0;
            }
            tx.rollback().await?;
            outcome
        } else {
            if let Some(set_sql) = Self::search_path_set_sql(&schema) {
                sqlx::query(&set_sql).execute(&mut *conn).await?;
            }
            run_cancellable_statements(&mut conn, statements, &mut cancel, token, &report_error)
                .await
        };
        if stopped || *cancel.borrow() {
            conn.close().await?;
        }
        result
    }

    async fn run_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_statements_checked(sql, false, namespace).await
    }

    async fn execute_schema_script_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<(), AppError> {
        let statements = crate::drivers::schema_script_statements(sql)?;
        let schema = namespace
            .filter(|value| !value.trim().is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| self.effective_schema(None));
        if schema.is_empty() || schema == "*" {
            return Err(AppError::new(
                "A specific schema is required for schema changes",
            ));
        }
        let timeout: (String,) = sqlx::query_as("SELECT current_setting('statement_timeout')")
            .fetch_one(&self.pool)
            .await?;
        // A fresh connection cannot contain a pooled session's temporary tables.
        let mut conn = sqlx::PgConnection::connect_with(&self.pool.connect_options()).await?;
        let mut tx = conn.begin().await?;
        sqlx::query("SELECT set_config('statement_timeout', $1, true)")
            .bind(timeout.0)
            .execute(&mut *tx)
            .await?;
        sqlx::query("SELECT set_config('search_path', $1, true)")
            .bind(postgres_backup::quote_ident(&schema))
            .execute(&mut *tx)
            .await?;
        for (index, statement) in statements.iter().enumerate() {
            if let Err(error) = sqlx::query(statement).execute(&mut *tx).await {
                tx.rollback().await?;
                return Err(AppError::new(format!(
                    "Schema statement {}/{} failed: {}. All changes were rolled back.",
                    index + 1,
                    statements.len(),
                    error
                )));
            }
        }
        tx.commit().await?;
        if let Ok(mut cache) = self.type_cache.write() {
            cache.clear();
        }
        Ok(())
    }

    async fn run_read_only_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_read_only_query_in(None, sql).await
    }

    async fn run_read_only_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_statements_checked(sql, true, namespace).await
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
        self.driver_generate_logical_dump().await
    }

    async fn generate_logical_dump_in(&self, namespace: Option<&str>) -> Result<String, AppError> {
        self.driver_generate_logical_dump_in(namespace).await
    }

    async fn backup_to_path(&self, output_path: &std::path::Path) -> Result<(), AppError> {
        self.driver_backup_to_path(output_path).await
    }

    async fn backup_to_path_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
    ) -> Result<(), AppError> {
        self.driver_backup_to_path_in(namespace, output_path).await
    }

    async fn backup_to_path_cancellable_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
    ) -> Result<(), AppError> {
        self.driver_backup_to_path_cancellable_in(namespace, output_path, cancellation)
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

#[cfg(test)]
#[path = "postgres_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "postgres_array_bounds_live_tests.rs"]
mod array_bounds_live_tests;
#[cfg(test)]
#[path = "postgres_nested_money_live_tests.rs"]
mod nested_money_live_tests;
#[cfg(test)]
#[path = "postgres_write_live_tests.rs"]
mod write_live_tests;

#[cfg(test)]
#[path = "postgres_transfer_live_tests.rs"]
mod transfer_live_tests;

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
#[path = "postgres_live_tests.rs"]
mod live_tests;
