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

#[derive(Clone, Copy, Debug)]
enum PgColumnType {
    Bool,
    Int2,
    Int4,
    Int8,
    Float4,
    Float8,
    Numeric,
    Date,
    Time,
    Timestamp,
    Timestamptz,
    Json,
    Uuid,
    Text,
    Unknown,
}

fn classify_pg_type(name: &str) -> PgColumnType {
    match name.to_uppercase().as_str() {
        "BOOL" | "BOOLEAN" => PgColumnType::Bool,
        "INT2" | "SMALLINT" | "SMALLSERIAL" => PgColumnType::Int2,
        "INT4" | "INT" | "INTEGER" | "SERIAL" => PgColumnType::Int4,
        "INT8" | "BIGINT" | "BIGSERIAL" => PgColumnType::Int8,
        "FLOAT4" | "REAL" => PgColumnType::Float4,
        "FLOAT8" | "DOUBLE PRECISION" => PgColumnType::Float8,
        "NUMERIC" | "DECIMAL" | "MONEY" => PgColumnType::Numeric,
        "DATE" => PgColumnType::Date,
        "TIME" | "TIMETZ" => PgColumnType::Time,
        "TIMESTAMP" => PgColumnType::Timestamp,
        "TIMESTAMPTZ" => PgColumnType::Timestamptz,
        "JSON" | "JSONB" => PgColumnType::Json,
        "UUID" => PgColumnType::Uuid,
        "VARCHAR" | "CHAR" | "BPCHAR" | "TEXT" | "NAME" => PgColumnType::Text,
        _ => PgColumnType::Unknown,
    }
}

fn decode_pg_cell_fallback(row: &sqlx::postgres::PgRow, i: usize) -> Value {
    row.try_get::<Option<String>, _>(i)
        .map(|v| v.map_or(Value::Null, Value::String))
        .or_else(|_| {
            row.try_get::<Option<i64>, _>(i)
                .map(|v| v.map_or(Value::Null, |n| json!(n)))
        })
        .or_else(|_| {
            row.try_get::<Option<f64>, _>(i)
                .map(|v| v.map_or(Value::Null, |n| json!(n)))
        })
        .or_else(|_| {
            row.try_get::<Option<bool>, _>(i)
                .map(|v| v.map_or(Value::Null, Value::Bool))
        })
        .or_else(|_| {
            row.try_get::<Option<sqlx::types::Json<serde_json::Value>>, _>(i)
                .map(|v| v.map_or(Value::Null, |j| j.0))
        })
        .unwrap_or(Value::Null)
}

fn decode_pg_cell(row: &sqlx::postgres::PgRow, i: usize, col_type: PgColumnType) -> Value {
    let res = match col_type {
        PgColumnType::Bool => row
            .try_get::<Option<bool>, _>(i)
            .map(|v| v.map_or(Value::Null, Value::Bool)),
        PgColumnType::Int2 => row
            .try_get::<Option<i16>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        PgColumnType::Int4 => row
            .try_get::<Option<i32>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        PgColumnType::Int8 => row
            .try_get::<Option<i64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        PgColumnType::Float4 => row
            .try_get::<Option<f32>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n as f64))),
        PgColumnType::Float8 => row
            .try_get::<Option<f64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        PgColumnType::Numeric => row
            .try_get::<Option<bigdecimal::BigDecimal>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| Value::String(n.to_string()))),
        PgColumnType::Date => row
            .try_get::<Option<chrono::NaiveDate>, _>(i)
            .map(|v| v.map_or(Value::Null, |d| Value::String(d.to_string()))),
        PgColumnType::Time => row
            .try_get::<Option<chrono::NaiveTime>, _>(i)
            .map(|v| v.map_or(Value::Null, |t| Value::String(t.to_string()))),
        PgColumnType::Timestamp => row
            .try_get::<Option<chrono::NaiveDateTime>, _>(i)
            .map(|v| v.map_or(Value::Null, |dt| Value::String(dt.to_string()))),
        PgColumnType::Timestamptz => row
            .try_get::<Option<chrono::DateTime<chrono::Utc>>, _>(i)
            .map(|v| v.map_or(Value::Null, |dt| Value::String(dt.to_rfc3339()))),
        PgColumnType::Json => row
            .try_get::<Option<sqlx::types::Json<serde_json::Value>>, _>(i)
            .map(|v| v.map_or(Value::Null, |j| j.0)),
        PgColumnType::Uuid => row
            .try_get::<Option<sqlx::types::Uuid>, _>(i)
            .map(|v| v.map_or(Value::Null, |u| Value::String(u.to_string()))),
        PgColumnType::Text => row
            .try_get::<Option<String>, _>(i)
            .map(|v| v.map_or(Value::Null, Value::String)),
        PgColumnType::Unknown => return decode_pg_cell_fallback(row, i),
    };

    res.unwrap_or_else(|_| decode_pg_cell_fallback(row, i))
}

pub struct PostgresDriver {
    pub pool: sqlx::PgPool,
    pub schema: std::sync::RwLock<String>,
    pub type_cache: std::sync::RwLock<HashMap<String, HashMap<String, String>>>,
}

impl PostgresDriver {
    fn effective_schema(&self, namespace: Option<&str>) -> String {
        match namespace.map(str::trim).filter(|s| !s.is_empty()) {
            Some(ns) => ns.to_string(),
            None => self.schema.read().unwrap().clone(),
        }
    }

    fn search_path_set_sql(schema: &str) -> Option<String> {
        let trimmed = schema.trim();
        if trimmed.is_empty() || trimmed == "*" {
            return None;
        }
        if trimmed == "public" {
            Some("SET search_path TO \"public\"".to_string())
        } else {
            Some(format!(
                "SET search_path TO {}, \"public\"",
                postgres_backup::quote_ident(trimmed)
            ))
        }
    }

    /// Shared body of `run_query` / `run_read_only_query`. In read-only mode the
    /// statements run inside a read-only transaction that is always rolled back.
    async fn run_statements_checked(
        &self,
        sql: &str,
        read_only: bool,
        namespace: Option<&str>,
    ) -> Result<QueryResult, AppError> {
        let statements = split_sql_statements(sql);
        if statements.is_empty() {
            return Ok(QueryResult {
                columns: vec![],
                rows: vec![],
                rows_affected: Some(0),
                execution_log: Some(vec![]),
            });
        }

        let mut conn = self.pool.acquire().await.map_err(AppError::from)?;
        let schema = self.effective_schema(namespace);
        if let Some(set_sql) = Self::search_path_set_sql(&schema) {
            sqlx::query(&set_sql).execute(&mut *conn).await?;
        }
        if !read_only {
            return run_statements(&mut conn, statements, None).await;
        }
        // `Transaction` rolls back on drop, so a cancelled future (e.g. a timeout)
        // cannot return the connection to the pool inside an open transaction.
        let mut tx = conn.begin_with("BEGIN READ ONLY").await?;
        let result = run_statements(&mut tx, statements, None).await;
        // The outcome is already decided; a failed rollback is retried by sqlx on drop.
        tx.rollback().await.ok();
        result
    }
    fn resolve_schema_and_table<'a>(&'a self, table: &'a str) -> (String, &'a str) {
        if let Some((s, t)) = table.split_once('.') {
            (s.trim_matches('"').to_string(), t.trim_matches('"'))
        } else {
            let schema = self.schema.read().unwrap().clone();
            (schema, table.trim_matches('"'))
        }
    }

    fn resolve_table_in<'a>(
        &'a self,
        table: &'a str,
        namespace: Option<&str>,
    ) -> (String, &'a str) {
        match namespace.map(str::trim).filter(|s| !s.is_empty()) {
            Some(namespace) => {
                let quoted_prefix = format!("{}.", postgres_backup::quote_ident(namespace));
                let raw_prefix = format!("{namespace}.");
                let rest = table
                    .strip_prefix(&quoted_prefix)
                    .or_else(|| table.strip_prefix(&raw_prefix))
                    .unwrap_or(table);
                (namespace.to_string(), rest.trim_matches('"'))
            }
            None => self.resolve_schema_and_table(table),
        }
    }

    fn resolve_batch_table<'a>(
        &'a self,
        table: &'a str,
        namespace: Option<&str>,
    ) -> (String, &'a str) {
        self.resolve_table_in(table, namespace)
    }

    #[cfg(test)]
    fn qualified_table_sql(&self, table: &str) -> String {
        self.qualified_table_sql_in(table, None)
    }

    async fn describe_exact_table(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ColumnInfo>, AppError> {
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
        .bind(schema)
        .bind(table)
        .fetch_all(&self.pool)
        .await?;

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

    /// `"schema"."table"` using the same schema resolution as edits, so a preview reads the
    /// table an apply will write (not whatever `search_path` happens to resolve).
    fn qualified_table_sql_in(&self, table: &str, namespace: Option<&str>) -> String {
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        format!(
            "{}.{}",
            postgres_backup::quote_ident(&schema),
            postgres_backup::quote_ident(table_clean)
        )
    }

    async fn get_column_types_in(
        &self,
        table: &str,
        namespace: Option<&str>,
    ) -> HashMap<String, String> {
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let key = format!("{}.{}", schema, table_clean);
        {
            if let Ok(cache) = self.type_cache.read() {
                if let Some(types) = cache.get(&key) {
                    return types.clone();
                }
            }
        }
        let types = match <Self as Driver>::describe_table_in(self, namespace, table).await {
            Ok(cols) => cols
                .into_iter()
                .map(|c| (c.name, c.data_type.to_lowercase()))
                .collect(),
            Err(_) => HashMap::new(),
        };
        if let Ok(mut cache) = self.type_cache.write() {
            cache.insert(key, types.clone());
        }
        types
    }
}

/// Runs every statement on `conn`, returning the last result set (or the DML total).
async fn run_statements(
    conn: &mut sqlx::PgConnection,
    statements: Vec<String>,
    cancel: Option<tokio::sync::watch::Receiver<bool>>,
) -> Result<QueryResult, AppError> {
    let mut logs = Vec::new();
    let mut last_columns = Vec::new();
    let mut last_rows = Vec::new();
    let mut total_affected: u64 = 0;
    let mut has_dml = false;

    for stmt in statements {
        if cancel.as_ref().is_some_and(|signal| *signal.borrow()) {
            return Err(AppError::new(
                "Query stopped. Earlier statements may already have completed.",
            ));
        }
        let start = std::time::Instant::now();
        if is_select(&stmt) {
            let row_cap = if crate::drivers::has_top_level_limit(&stmt) {
                50_000
            } else {
                5_000
            };
            let effective_stmt = apply_server_limit(&stmt, row_cap + 1);
            let mut stream = sqlx::query(&effective_stmt).fetch(&mut *conn);
            let mut rows = Vec::new();
            let mut columns: Vec<String> = Vec::new();
            let mut col_decoders: Vec<PgColumnType> = Vec::new();

            while let Some(row_result) = stream.next().await {
                let row = match row_result {
                    Ok(r) => r,
                    Err(e) => {
                        logs.push(StatementLog {
                            sql: stmt.clone(),
                            rows_affected: None,
                            rows_count: None,
                            elapsed_ms: start.elapsed().as_millis() as u64,
                            status: "error".to_string(),
                            error: Some(e.to_string()),
                        });
                        return Err(AppError::new(format!(
                            "Error executing query: {}\n{}",
                            stmt, e
                        )));
                    }
                };
                if columns.is_empty() {
                    columns = row.columns().iter().map(|c| c.name().to_string()).collect();
                    col_decoders = row
                        .columns()
                        .iter()
                        .map(|c| classify_pg_type(c.type_info().name()))
                        .collect();
                }
                let cells: Vec<Value> = col_decoders
                    .iter()
                    .enumerate()
                    .map(|(i, dec)| decode_pg_cell(&row, i, *dec))
                    .collect();
                rows.push(cells);
                if rows.len() >= row_cap {
                    break;
                }
            }

            let row_count = rows.len();
            logs.push(StatementLog {
                sql: stmt.clone(),
                rows_affected: None,
                rows_count: Some(row_count),
                elapsed_ms: start.elapsed().as_millis() as u64,
                status: "success".to_string(),
                error: None,
            });
            last_columns = columns;
            last_rows = rows;
        } else {
            let r = match sqlx::query(&stmt).execute(&mut *conn).await {
                Ok(res) => res,
                Err(e) => {
                    logs.push(StatementLog {
                        sql: stmt.clone(),
                        rows_affected: None,
                        rows_count: None,
                        elapsed_ms: start.elapsed().as_millis() as u64,
                        status: "error".to_string(),
                        error: Some(e.to_string()),
                    });
                    return Err(AppError::new(format!(
                        "Error executing command: {}\n{}",
                        stmt, e
                    )));
                }
            };
            let affected = r.rows_affected();
            total_affected += affected;
            has_dml = true;
            logs.push(StatementLog {
                sql: stmt.clone(),
                rows_affected: Some(affected),
                rows_count: None,
                elapsed_ms: start.elapsed().as_millis() as u64,
                status: "success".to_string(),
                error: None,
            });
        }
    }

    let rows_affected = if has_dml && last_rows.is_empty() {
        Some(total_affected)
    } else {
        None
    };

    Ok(QueryResult {
        columns: last_columns,
        rows: last_rows,
        rows_affected,
        execution_log: Some(logs),
    })
}

async fn run_cancellable_statements(
    conn: &mut sqlx::PgConnection,
    statements: Vec<String>,
    cancel: &mut tokio::sync::watch::Receiver<bool>,
    token: Option<sqlx::postgres::PgCancelToken>,
    report_error: &Arc<dyn Fn(String) + Send + Sync>,
) -> (Result<QueryResult, AppError>, bool) {
    let execution = run_statements(conn, statements, Some(cancel.clone()));
    tokio::pin!(execution);
    let mut attempted = false;
    let mut retry = false;
    loop {
        tokio::select! {
            biased;
            result = &mut execution => return (
                if attempted {
                    result.map_err(|error| AppError::new(format!("Stop requested; earlier statements may already have completed. {error}")))
                } else { result },
                attempted,
            ),
            _ = async {
                if retry { tokio::time::sleep(std::time::Duration::from_millis(250)).await; }
                else { let _ = cancel.changed().await; }
            } => {
                attempted = true;
                let Some(token) = &token else {
                    report_error("Could not stop the query: the server did not provide a cancellation key. It may still be running.".to_string());
                    continue;
                };
                let cancellation = tokio::time::timeout(std::time::Duration::from_secs(5), token.cancel()).await;
                let reason = match cancellation {
                    Ok(Ok(())) => {
                        // CancelRequest has no acknowledgement and can arrive before
                        // the server starts the statement. Retry while it is running.
                        retry = true;
                        continue;
                    }
                    Ok(Err(error)) => error.to_string(),
                    Err(_) => "the cancellation request timed out".to_string(),
                };
                retry = false;
                report_error(format!("Could not stop the query: {reason}. It may still be running; you can retry."));
            }
        }
    }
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
        let schema = self.effective_schema(namespace);
        let rows = sqlx::query_as::<_, (String, String, String, bool, bool)>(
            "SELECT
                c.relname::text AS table_name,
                a.attname::text AS column_name,
                format_type(a.atttypid, a.atttypmod) AS data_type,
                NOT a.attnotnull AS is_nullable,
                COALESCE(pk.is_pk, false) AS is_pk
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = c.oid
             LEFT JOIN (
                 SELECT i.indrelid, unnest(i.indkey) AS attnum, true AS is_pk
                 FROM pg_index i
                 WHERE i.indisprimary
             ) pk ON pk.indrelid = c.oid AND pk.attnum = a.attnum
             WHERE n.nspname = $1
               AND c.relkind = 'r'
               AND a.attnum > 0
               AND NOT a.attisdropped
             ORDER BY c.relname, a.attnum",
        )
        .bind(&schema)
        .fetch_all(&self.pool)
        .await?;

        let mut map: std::collections::BTreeMap<String, Vec<ColumnInfo>> =
            std::collections::BTreeMap::new();
        for (table_name, col_name, data_type, nullable, is_pk) in rows {
            map.entry(table_name).or_default().push(ColumnInfo {
                name: col_name,
                data_type,
                nullable,
                is_pk,
            });
        }

        let idx_rows = sqlx::query_as::<_, (String, String, String, bool, String, String)>(
            "SELECT \
               t.relname::text AS table_name, \
               i.relname::text AS index_name, \
               COALESCE( \
                 (SELECT string_agg(pg_get_indexdef(ix.indexrelid, k::int, true), ', ' ORDER BY k) \
                  FROM generate_series(1, ix.indnkeyatts::int) AS k), \
                 pg_get_indexdef(ix.indexrelid) \
               ) AS columns, \
               ix.indisunique, \
               am.amname::text, \
               pg_get_indexdef(ix.indexrelid) AS definition \
             FROM pg_class t \
             JOIN pg_index ix ON t.oid = ix.indrelid \
             JOIN pg_class i  ON i.oid = ix.indexrelid \
             JOIN pg_am am    ON am.oid = i.relam \
             JOIN pg_namespace n ON n.oid = t.relnamespace \
             WHERE n.nspname = $1 AND t.relkind = 'r' AND NOT ix.indisprimary \
               AND NOT EXISTS ( \
                 SELECT 1 FROM pg_constraint c \
                 WHERE c.conindid = ix.indexrelid AND c.contype IN ('u', 'x') \
               ) \
             ORDER BY t.relname, i.relname",
        )
        .bind(&schema)
        .fetch_all(&self.pool)
        .await?;

        let mut index_map: std::collections::HashMap<String, Vec<IndexInfo>> =
            std::collections::HashMap::new();
        for (table_name, name, columns, is_unique, index_type, definition) in idx_rows {
            index_map.entry(table_name).or_default().push(IndexInfo {
                name,
                columns,
                is_unique,
                index_type,
                definition: Some(definition),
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
        let (schema, table_clean) = match namespace.filter(|value| !value.is_empty()) {
            Some(schema) => (schema.to_string(), table),
            None => self.resolve_table_in(table, None),
        };
        let old_target = column.unwrap_or(table_clean);

        // 1. Quét View dependencies từ catalogs
        let view_rows = sqlx::query_as::<_, (String, String)>(
            "SELECT DISTINCT 
                dependent_view.relname AS view_name,
                pg_get_viewdef(dependent_view.oid, true) AS view_definition
             FROM pg_depend dep
             JOIN pg_rewrite re ON dep.objid = re.oid
             JOIN pg_class dependent_view ON re.ev_class = dependent_view.oid
             JOIN pg_class source_table ON dep.refobjid = source_table.oid
             JOIN pg_namespace n ON source_table.relnamespace = n.oid
             WHERE source_table.relname = $1 AND n.nspname = $2",
        )
        .bind(table_clean)
        .bind(&schema)
        .fetch_all(&self.pool)
        .await?;

        // 2. Quét Procedures/Functions dependencies
        let search_pattern = format!("%{}%", old_target);
        let proc_rows = sqlx::query_as::<_, (String, String)>(
            "SELECT p.proname AS procedure_name,
                    pg_get_functiondef(p.oid) AS procedure_definition
             FROM pg_proc p
             JOIN pg_namespace n ON p.pronamespace = n.oid
             WHERE n.nspname = $1 AND CASE WHEN p.prokind <> 'a' THEN pg_get_functiondef(p.oid) ILIKE $2 ELSE false END",
        )
        .bind(&schema)
        .bind(&search_pattern)
        .fetch_all(&self.pool)
        .await?;

        let mut dependencies = Vec::new();
        for (view_name, definition) in view_rows {
            dependencies.push(DependencyInfo {
                object_name: view_name,
                object_type: "View".to_string(),
                old_definition: definition.clone(),
                new_definition: definition,
            });
        }
        for (name, definition) in proc_rows {
            dependencies.push(DependencyInfo {
                object_name: name,
                object_type: "Procedure/Function".to_string(),
                old_definition: definition.clone(),
                new_definition: definition,
            });
        }

        // PostgreSQL tracks view dependencies by object identity across a rename.
        // Rewriting definitions as text or dropping views would destroy dependencies.
        let generated_ddl = if let Some(col) = column {
            format!(
                "ALTER TABLE {}.{} RENAME COLUMN {} TO {};",
                postgres_backup::quote_ident(&schema),
                postgres_backup::quote_ident(table_clean),
                postgres_backup::quote_ident(col),
                postgres_backup::quote_ident(new_name)
            )
        } else {
            format!(
                "ALTER TABLE {}.{} RENAME TO {};",
                postgres_backup::quote_ident(&schema),
                postgres_backup::quote_ident(table_clean),
                postgres_backup::quote_ident(new_name)
            )
        };

        Ok(RefactorPreview {
            dependencies,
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
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let rows = sqlx::query_as::<_, (String, String, bool, String, String)>(
            "SELECT \
               i.relname, \
               COALESCE( \
                 (SELECT string_agg(pg_get_indexdef(ix.indexrelid, k::int, true), ', ' ORDER BY k) \
                  FROM generate_series(1, ix.indnkeyatts::int) AS k), \
                 pg_get_indexdef(ix.indexrelid) \
               ) AS columns, \
               ix.indisunique, \
               am.amname, \
               pg_get_indexdef(ix.indexrelid) AS definition \
             FROM pg_class t \
             JOIN pg_index ix ON t.oid = ix.indrelid \
             JOIN pg_class i  ON i.oid = ix.indexrelid \
             JOIN pg_am am    ON am.oid = i.relam \
             JOIN pg_namespace n ON n.oid = t.relnamespace \
             WHERE n.nspname = $1 AND t.relname = $2 AND t.relkind = 'r' \
             ORDER BY i.relname",
        )
        .bind(&schema)
        .bind(table_clean)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(name, columns, is_unique, index_type, definition)| IndexInfo {
                    name,
                    columns,
                    is_unique,
                    index_type,
                    definition: Some(definition),
                },
            )
            .collect())
    }

    async fn list_foreign_keys(&self, table: &str) -> Result<Vec<ForeignKeyInfo>, AppError> {
        self.list_foreign_keys_in(None, table).await
    }

    async fn list_foreign_keys_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, AppError> {
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let rows = sqlx::query_as::<_, (String, String, String, String, Option<String>, Option<String>)>(
            "SELECT \
                con.conname, \
                array_to_string(array_agg(att.attname ORDER BY att.attnum), ','), \
                rel2.relname, \
                array_to_string(array_agg(att2.attname ORDER BY att2.attnum), ','), \
                con.confupdtype::text, \
                con.confdeltype::text \
             FROM pg_constraint con \
             JOIN pg_class rel  ON rel.oid = con.conrelid \
             JOIN pg_class rel2 ON rel2.oid = con.confrelid \
             JOIN pg_attribute att  ON att.attrelid = con.conrelid AND att.attnum = ANY(con.conkey) \
             JOIN pg_attribute att2 ON att2.attrelid = con.confrelid AND att2.attnum = ANY(con.confkey) \
                 AND array_position(con.conkey, att.attnum) = array_position(con.confkey, att2.attnum) \
             JOIN pg_namespace n ON n.oid = rel.relnamespace \
             WHERE con.contype = 'f' AND n.nspname = $1 AND rel.relname = $2 \
             GROUP BY con.conname, rel2.relname, con.confupdtype, con.confdeltype"
        )
        .bind(&schema)
        .bind(table_clean)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(name, columns, referenced_table, referenced_columns, on_update, on_delete)| {
                    ForeignKeyInfo {
                        name,
                        columns,
                        referenced_table,
                        referenced_columns,
                        on_update,
                        on_delete,
                    }
                },
            )
            .collect())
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
        let schema = self.effective_schema(namespace);
        let rows = sqlx::query_as::<
            _,
            (
                String,
                String,
                String,
                String,
                String,
                Option<String>,
                Option<String>,
            ),
        >(
            "SELECT \
                rel.relname::text AS table_name, \
                con.conname::text, \
                array_to_string(array_agg(att.attname ORDER BY att.attnum), ','), \
                rel2.relname::text, \
                array_to_string(array_agg(att2.attname ORDER BY att2.attnum), ','), \
                con.confupdtype::text, \
                con.confdeltype::text \
             FROM pg_constraint con \
             JOIN pg_class rel  ON rel.oid = con.conrelid \
             JOIN pg_class rel2 ON rel2.oid = con.confrelid \
             JOIN pg_attribute att  ON att.attrelid = con.conrelid AND att.attnum = ANY(con.conkey) \
             JOIN pg_attribute att2 ON att2.attrelid = con.confrelid AND att2.attnum = ANY(con.confkey) \
                 AND array_position(con.conkey, att.attnum) = array_position(con.confkey, att2.attnum) \
             JOIN pg_namespace n ON n.oid = rel.relnamespace \
             WHERE con.contype = 'f' AND n.nspname = $1 \
             GROUP BY rel.relname, con.conname, rel2.relname, con.confupdtype, con.confdeltype",
        )
        .bind(&schema)
        .fetch_all(&self.pool)
        .await?;

        let mut map: std::collections::HashMap<String, Vec<ForeignKeyInfo>> =
            std::collections::HashMap::new();
        for (
            table_name,
            name,
            columns,
            referenced_table,
            referenced_columns,
            on_update,
            on_delete,
        ) in rows
        {
            map.entry(table_name).or_default().push(ForeignKeyInfo {
                name,
                columns,
                referenced_table,
                referenced_columns,
                on_update,
                on_delete,
            });
        }
        Ok(map)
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

        let mut batcher = RecordBatcher::new(tx, batch_size);
        batcher.send_columns(columns.clone()).await?;
        let mut stream = sqlx::query(&sql).fetch(&mut conn);
        while let Some(row) = stream.next().await {
            let row = row?;
            let record = columns
                .iter()
                .zip(&decoders)
                .enumerate()
                .map(|(i, (col, decoder))| (col.clone(), decode_pg_cell(&row, i, *decoder)))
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
        let table = &input.table;
        let namespace = input.namespace.as_deref();
        let values = &input.values;

        if values.is_empty() {
            return Err(AppError::new("insert_row requires at least one value"));
        }

        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let table_quoted = format!(
            "\"{}\".\"{}\"",
            schema.replace('"', "\"\""),
            table_clean.replace('"', "\"\"")
        );
        let columns: Vec<String> = values.keys().cloned().collect();
        let column_list = columns
            .iter()
            .map(|c| format!("\"{}\"", c.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(", ");

        let col_types = self.get_column_types_in(table, namespace).await;
        let mut placeholders = Vec::new();
        for (idx, col) in columns.iter().enumerate() {
            let col_type = col_types.get(col).map(|s| s.as_str()).unwrap_or("");
            if col_type.to_lowercase().contains("uuid") {
                placeholders.push(format!("${}::uuid", idx + 1));
            } else {
                placeholders.push(format!("${}", idx + 1));
            }
        }
        let placeholder_list = placeholders.join(", ");

        let sql = format!(
            "INSERT INTO {} ({}) VALUES ({})",
            table_quoted, column_list, placeholder_list
        );

        let mut query = sqlx::query(&sql);
        for col in &columns {
            if let Some(val) = values.get(col) {
                let col_type = col_types.get(col).map(|s| s.as_str());
                query = bind_postgres_value_typed(query, val, col_type);
            }
        }

        let result = query.execute(&self.pool).await?;

        Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(result.rows_affected()),
            execution_log: None,
        })
    }

    async fn update_row(
        &self,
        input: crate::model::UpdateRowInput,
    ) -> Result<QueryResult, AppError> {
        let (schema, table_clean) = self.resolve_table_in(&input.table, input.namespace.as_deref());
        let columns = self.describe_exact_table(&schema, table_clean).await?;
        super::row_identity::validate_single_primary_key(
            &input.table,
            &columns,
            [&input.pk_column],
        )?;
        let pk_column = &input.pk_column;
        let pk_value = &input.pk_value;
        let values = &input.values;

        if values.is_empty() {
            return Err(AppError::new("update_row requires at least one value"));
        }

        let table_quoted = format!(
            "\"{}\".\"{}\"",
            schema.replace('"', "\"\""),
            table_clean.replace('"', "\"\"")
        );
        let pk_column_quoted = format!("\"{}\"", pk_column.replace('"', "\"\""));

        let col_types: HashMap<String, String> = columns
            .into_iter()
            .map(|col| (col.name, col.data_type.to_lowercase()))
            .collect();
        let mut set_clauses = Vec::new();
        let mut param_index = 1;
        for col in values.keys() {
            let col_type = col_types.get(col).map(|s| s.as_str()).unwrap_or("");
            let placeholder = if col_type.to_lowercase().contains("uuid") {
                format!("${}::uuid", param_index)
            } else {
                format!("${}", param_index)
            };
            set_clauses.push(format!(
                "\"{}\" = {}",
                col.replace('"', "\"\""),
                placeholder
            ));
            param_index += 1;
        }
        let set_list = set_clauses.join(", ");

        let pk_type = col_types.get(pk_column).map(|s| s.as_str()).unwrap_or("");
        let pk_placeholder = if pk_type.to_lowercase().contains("uuid") {
            format!("${}::uuid", param_index)
        } else {
            format!("${}", param_index)
        };

        let sql = format!(
            "UPDATE {} SET {} WHERE {} = {}",
            table_quoted, set_list, pk_column_quoted, pk_placeholder
        );

        let mut query = sqlx::query(&sql);
        for col in values.keys() {
            if let Some(val) = values.get(col) {
                let col_type = col_types.get(col).map(|s| s.as_str());
                query = bind_postgres_value_typed(query, val, col_type);
            }
        }
        let pk_type_opt = col_types.get(pk_column).map(|s| s.as_str());
        query = bind_postgres_value_typed(query, pk_value, pk_type_opt);

        let result = query.execute(&self.pool).await?;

        Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(result.rows_affected()),
            execution_log: None,
        })
    }

    async fn delete_row(
        &self,
        input: crate::model::DeleteRowInput,
    ) -> Result<QueryResult, AppError> {
        let (schema, table_clean) = self.resolve_table_in(&input.table, input.namespace.as_deref());
        let columns = self.describe_exact_table(&schema, table_clean).await?;
        super::row_identity::validate_single_primary_key(
            &input.table,
            &columns,
            [&input.pk_column],
        )?;
        let pk_column = &input.pk_column;
        let pk_value = &input.pk_value;

        let table_quoted = format!(
            "\"{}\".\"{}\"",
            schema.replace('"', "\"\""),
            table_clean.replace('"', "\"\"")
        );
        let pk_column_quoted = format!("\"{}\"", pk_column.replace('"', "\"\""));

        let col_types: HashMap<String, String> = columns
            .into_iter()
            .map(|col| (col.name, col.data_type.to_lowercase()))
            .collect();
        let pk_type = col_types.get(pk_column).map(|s| s.as_str()).unwrap_or("");
        let pk_placeholder = if pk_type.to_lowercase().contains("uuid") {
            "$1::uuid"
        } else {
            "$1"
        };
        let sql = format!(
            "DELETE FROM {} WHERE {} = {}",
            table_quoted, pk_column_quoted, pk_placeholder
        );

        let pk_type_opt = col_types.get(pk_column).map(|s| s.as_str());
        let mut query = sqlx::query(&sql);
        query = bind_postgres_value_typed(query, pk_value, pk_type_opt);

        let result = query.execute(&self.pool).await?;

        Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(result.rows_affected()),
            execution_log: None,
        })
    }

    async fn apply_batch_edits(&self, input: BatchEditInput) -> Result<QueryResult, AppError> {
        let (schema, table_clean) =
            self.resolve_batch_table(&input.table, input.namespace.as_deref());
        let columns = self.describe_exact_table(&schema, table_clean).await?;
        if !input.updates.is_empty() || !input.deletes.is_empty() {
            super::row_identity::validate_single_primary_key(
                &input.table,
                &columns,
                input
                    .updates
                    .iter()
                    .map(|row| &row.pk_column)
                    .chain(input.deletes.iter().map(|row| &row.pk_column)),
            )?;
        }
        let col_types: HashMap<String, String> = columns
            .into_iter()
            .map(|col| (col.name, col.data_type.to_lowercase()))
            .collect();
        let mut tx = self.pool.begin().await?;
        let mut total_affected = 0;

        let table_quoted = format!(
            "\"{}\".\"{}\"",
            schema.replace('"', "\"\""),
            table_clean.replace('"', "\"\"")
        );

        for upd in input.updates {
            if upd.values.is_empty() {
                continue;
            }
            let sql = build_batch_update_sql(&table_quoted, &upd, &col_types);

            let mut query = sqlx::query(&sql);
            for col in upd.values.keys() {
                if let Some(val) = upd.values.get(col) {
                    let col_type = col_types.get(col).map(|s| s.as_str());
                    query = bind_postgres_value_typed(query, val, col_type);
                }
            }
            let pk_type_opt = col_types.get(&upd.pk_column).map(|s| s.as_str());
            query = bind_postgres_value_typed(query, &upd.pk_value, pk_type_opt);
            for (col, val) in &upd.expected {
                let col_type = col_types.get(col).map(|s| s.as_str());
                query = bind_postgres_value_typed(query, val, col_type);
            }

            let r = query.execute(&mut *tx).await?;
            if !upd.expected.is_empty() && r.rows_affected() != 1 {
                // Dropping `tx` rolls the whole batch back.
                return Err(AppError::new(format!(
                    "Row {} changed since the preview; no changes were applied.",
                    upd.pk_value
                )));
            }
            total_affected += r.rows_affected();
        }

        for ins in input.inserts {
            if ins.values.is_empty() {
                continue;
            }
            let columns: Vec<String> = ins.values.keys().cloned().collect();
            let column_list = columns
                .iter()
                .map(|c| format!("\"{}\"", c.replace('"', "\"\"")))
                .collect::<Vec<_>>()
                .join(", ");

            let mut placeholders = Vec::new();
            for (idx, col) in columns.iter().enumerate() {
                let col_type = col_types.get(col).map(|s| s.as_str()).unwrap_or("");
                if col_type.to_lowercase().contains("uuid") {
                    placeholders.push(format!("${}::uuid", idx + 1));
                } else {
                    placeholders.push(format!("${}", idx + 1));
                }
            }
            let placeholder_list = placeholders.join(", ");

            let sql = format!(
                "INSERT INTO {} ({}) VALUES ({})",
                table_quoted, column_list, placeholder_list
            );

            let mut query = sqlx::query(&sql);
            for col in &columns {
                if let Some(val) = ins.values.get(col) {
                    let col_type = col_types.get(col).map(|s| s.as_str());
                    query = bind_postgres_value_typed(query, val, col_type);
                }
            }

            let r = query.execute(&mut *tx).await?;
            total_affected += r.rows_affected();
        }

        for del in input.deletes {
            let pk_column_quoted = format!("\"{}\"", del.pk_column.replace('"', "\"\""));
            let pk_type = col_types
                .get(&del.pk_column)
                .map(|s| s.as_str())
                .unwrap_or("");
            let pk_placeholder = if pk_type.to_lowercase().contains("uuid") {
                "$1::uuid"
            } else {
                "$1"
            };
            let sql = format!(
                "DELETE FROM {} WHERE {} = {}",
                table_quoted, pk_column_quoted, pk_placeholder
            );

            let pk_type_opt = col_types.get(&del.pk_column).map(|s| s.as_str());
            let mut query = sqlx::query(&sql);
            query = bind_postgres_value_typed(query, &del.pk_value, pk_type_opt);

            let r = query.execute(&mut *tx).await?;
            total_affected += r.rows_affected();
        }

        tx.commit().await?;

        Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(total_affected),
            execution_log: None,
        })
    }

    async fn bulk_insert(
        &self,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        self.bulk_insert_in(None, table, columns, rows).await
    }

    async fn bulk_insert_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        if rows.is_empty() || columns.is_empty() {
            return Ok(());
        }

        let col_types = self.get_column_types_in(table, namespace).await;
        for row in &rows {
            for (column, value) in columns.iter().zip(row) {
                if value.as_str().is_some_and(|s| s.trim().is_empty())
                    && col_types
                        .get(column)
                        .is_some_and(|ty| empty_string_binds_as_null(ty))
                {
                    return Err(AppError::new(format!(
                        "Empty text cannot be inserted into typed column '{column}'. Provide an explicit null or a valid value."
                    )));
                }
            }
        }
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let table_quoted = format!(
            "\"{}\".\"{}\"",
            schema.replace('"', "\"\""),
            table_clean.replace('"', "\"\"")
        );
        let col_list = columns
            .iter()
            .map(|c| format!("\"{}\"", c.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(", ");

        let mut tx = self.pool.begin().await?;

        let params_per_row = columns.len();
        let max_rows_per_batch = std::cmp::max(1, 5000 / params_per_row);

        for chunk in rows.chunks(max_rows_per_batch) {
            let mut sql = format!("INSERT INTO {} ({}) VALUES ", table_quoted, col_list);
            let mut values_parts = Vec::new();

            let mut param_idx = 1;
            for _ in chunk {
                let mut row_placeholders = Vec::with_capacity(params_per_row);
                for col in columns {
                    let col_type = col_types.get(col).map(|s| s.as_str()).unwrap_or("");
                    if col_type.to_lowercase().contains("uuid") {
                        row_placeholders.push(format!("${}::uuid", param_idx));
                    } else {
                        row_placeholders.push(format!("${}", param_idx));
                    }
                    param_idx += 1;
                }
                values_parts.push(format!("({})", row_placeholders.join(", ")));
            }
            sql.push_str(&values_parts.join(", "));

            let mut query = sqlx::query(&sql);
            for row in chunk {
                for (i, val) in row.iter().enumerate() {
                    let col_name = columns.get(i);
                    let col_type = col_name.and_then(|c| col_types.get(c)).map(|s| s.as_str());
                    query = bind_postgres_value_typed(query, val, col_type);
                }
            }
            query.execute(&mut *tx).await?;
        }

        tx.commit().await?;
        Ok(())
    }

    async fn generate_logical_dump(&self) -> Result<String, AppError> {
        self.generate_logical_dump_in(None).await
    }

    async fn generate_logical_dump_in(&self, namespace: Option<&str>) -> Result<String, AppError> {
        let schema = self.effective_schema(namespace);
        let schemas: Vec<String> = if schema.is_empty() || schema == "*" {
            let all = self.list_schemas().await?;
            if all.is_empty() {
                vec!["public".to_string()]
            } else {
                all.into_iter().map(|s| s.name).collect()
            }
        } else {
            vec![schema]
        };
        postgres_backup::generate_dump(&self.pool, &schemas).await
    }

    async fn backup_to_path(&self, output_path: &std::path::Path) -> Result<(), AppError> {
        self.backup_to_path_in(None, output_path).await
    }

    async fn backup_to_path_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
    ) -> Result<(), AppError> {
        let cancellation = crate::backup_cancellation::BackupCancellation::default();
        self.backup_to_path_cancellable_in(namespace, output_path, &cancellation)
            .await
    }

    async fn backup_to_path_cancellable_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
    ) -> Result<(), AppError> {
        let schema = self.effective_schema(namespace);
        let schemas: Vec<String> = if schema.is_empty() || schema == "*" {
            let all = self.list_schemas().await?;
            if all.is_empty() {
                vec!["public".to_string()]
            } else {
                all.into_iter().map(|s| s.name).collect()
            }
        } else {
            vec![schema]
        };
        let file = tokio::fs::File::create(output_path)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        let mut writer = crate::backup_cancellation::CancellableWriter::new(
            tokio::io::BufWriter::new(file),
            cancellation,
        );
        postgres_backup::generate_dump_to_writer(&self.pool, &schemas, &mut writer).await?;
        tokio::io::AsyncWriteExt::flush(&mut writer)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    async fn execute_script(
        &self,
        statements: &[String],
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize) + Send + Sync),
    ) -> Result<ScriptOutcome, AppError> {
        self.execute_script_in(None, statements, continue_on_error, on_progress, None)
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
        let schema = self.effective_schema(namespace);
        let outcome = postgres_backup::execute_script(
            &self.pool,
            &schema,
            statements,
            continue_on_error,
            on_progress,
            cancellation,
        )
        .await?;
        // Restored tables may have new column types.
        if let Ok(mut cache) = self.type_cache.write() {
            cache.clear();
        }
        Ok(outcome)
    }
}

/// Builds the `UPDATE ... SET ... WHERE ...` statement for a single row in `apply_batch_edits`,
/// including NULL-safe optimistic lock predicates for every column in `upd.expected`.
#[must_use]
fn build_batch_update_sql(
    table_quoted: &str,
    upd: &crate::model::UpdateRowInput,
    col_types: &HashMap<String, String>,
) -> String {
    let pk_column_quoted = format!("\"{}\"", upd.pk_column.replace('"', "\"\""));
    let mut set_clauses = Vec::new();
    let mut param_index = 1;
    for col in upd.values.keys() {
        let col_type = col_types.get(col).map(|s| s.as_str()).unwrap_or("");
        let placeholder = if col_type.to_lowercase().contains("uuid") {
            format!("${}::uuid", param_index)
        } else {
            format!("${}", param_index)
        };
        set_clauses.push(format!(
            "\"{}\" = {}",
            col.replace('"', "\"\""),
            placeholder
        ));
        param_index += 1;
    }
    let set_list = set_clauses.join(", ");

    let pk_type = col_types
        .get(&upd.pk_column)
        .map(|s| s.as_str())
        .unwrap_or("");
    let pk_placeholder = if pk_type.to_lowercase().contains("uuid") {
        format!("${}::uuid", param_index)
    } else {
        format!("${}", param_index)
    };

    let expected_cols: Vec<(&str, Option<&str>)> = upd
        .expected
        .keys()
        .map(|col| (col.as_str(), col_types.get(col).map(String::as_str)))
        .collect();
    format!(
        "UPDATE {} SET {} WHERE {} = {}{}",
        table_quoted,
        set_list,
        pk_column_quoted,
        pk_placeholder,
        expected_predicates(&expected_cols, param_index + 1)
    )
}

/// ` AND "col" IS NOT DISTINCT FROM $n` for every expected column (NULL-safe), numbering
/// placeholders from `first_param`. Columns whose PostgreSQL type lacks a direct `=`
/// operator (`json`, `xml`, and geometric types) are cast to a comparable representation.
#[must_use]
fn expected_predicates(cols: &[(&str, Option<&str>)], first_param: usize) -> String {
    cols.iter()
        .enumerate()
        .map(|(i, (name, col_type))| {
            let n = first_param + i;
            let quoted = format!("\"{}\"", name.replace('"', "\"\""));
            let ty = col_type.unwrap_or("").trim().to_ascii_lowercase();
            if ty.contains("uuid") {
                format!(" AND {quoted} IS NOT DISTINCT FROM ${n}::uuid")
            } else if ty == "json" {
                format!(" AND {quoted}::jsonb IS NOT DISTINCT FROM ${n}::jsonb")
            } else if matches!(
                ty.as_str(),
                "xml" | "point" | "line" | "lseg" | "box" | "path" | "polygon" | "circle"
            ) {
                format!(" AND {quoted}::text IS NOT DISTINCT FROM ${n}::text")
            } else {
                format!(" AND {quoted} IS NOT DISTINCT FROM ${n}")
            }
        })
        .collect()
}

fn empty_string_binds_as_null(column_type: &str) -> bool {
    let ty = column_type.to_lowercase();
    [
        "uuid",
        "bool",
        "int",
        "double",
        "float8",
        "real",
        "float4",
        "numeric",
        "decimal",
        "date",
        "timestamp",
    ]
    .iter()
    .any(|part| ty.contains(part))
}

fn bind_postgres_value_typed<'q>(
    query: sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments>,
    val: &'q serde_json::Value,
    col_type: Option<&str>,
) -> sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments> {
    let type_str = col_type.unwrap_or("").to_lowercase();

    // 1. Handle NULL
    if val.is_null() {
        if type_str.contains("uuid") {
            return query.bind(None::<uuid::Uuid>);
        } else if type_str.contains("bool") {
            return query.bind(None::<bool>);
        } else if type_str.contains("smallint") {
            return query.bind(None::<i16>);
        } else if type_str.contains("bigint") {
            return query.bind(None::<i64>);
        } else if type_str.contains("int") {
            return query.bind(None::<i32>);
        } else if type_str.contains("double") || type_str.contains("float8") {
            return query.bind(None::<f64>);
        } else if type_str.contains("real") || type_str.contains("float4") {
            return query.bind(None::<f32>);
        } else if type_str.contains("numeric") || type_str.contains("decimal") {
            return query.bind(None::<bigdecimal::BigDecimal>);
        } else if type_str.contains("date") && !type_str.contains("time") {
            return query.bind(None::<chrono::NaiveDate>);
        } else if type_str.contains("timestamp with time zone") || type_str.contains("timestamptz")
        {
            return query.bind(None::<chrono::DateTime<chrono::Utc>>);
        } else if type_str.contains("timestamp") {
            return query.bind(None::<chrono::NaiveDateTime>);
        } else if type_str.contains("json") {
            return query.bind(None::<sqlx::types::Json<serde_json::Value>>);
        } else {
            return query.bind(None::<String>);
        }
    }

    // 2. Specific column types
    if type_str.contains("uuid") {
        match val {
            serde_json::Value::String(s) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    query.bind(None::<uuid::Uuid>)
                } else if let Ok(u) = uuid::Uuid::parse_str(trimmed) {
                    query.bind(u)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("bool") {
        match val {
            serde_json::Value::Bool(b) => query.bind(*b),
            serde_json::Value::String(s) => {
                let lower = s.trim().to_lowercase();
                if lower == "true" || lower == "t" || lower == "1" || lower == "yes" {
                    query.bind(true)
                } else if lower == "false" || lower == "f" || lower == "0" || lower == "no" {
                    query.bind(false)
                } else if lower.is_empty() {
                    query.bind(None::<bool>)
                } else {
                    query.bind(s)
                }
            }
            serde_json::Value::Number(n) => query.bind(n.as_i64().is_some_and(|i| i != 0)),
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("smallint") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_i64().map(|v| v as i16)),
            serde_json::Value::String(s) => {
                if let Ok(i) = s.trim().parse::<i16>() {
                    query.bind(i)
                } else if s.trim().is_empty() {
                    query.bind(None::<i16>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("bigint") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_i64()),
            serde_json::Value::String(s) => {
                if let Ok(i) = s.trim().parse::<i64>() {
                    query.bind(i)
                } else if s.trim().is_empty() {
                    query.bind(None::<i64>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("int") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_i64().map(|v| v as i32)),
            serde_json::Value::String(s) => {
                if let Ok(i) = s.trim().parse::<i32>() {
                    query.bind(i)
                } else if s.trim().is_empty() {
                    query.bind(None::<i32>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("double") || type_str.contains("float8") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_f64()),
            serde_json::Value::String(s) => {
                if let Ok(f) = s.trim().parse::<f64>() {
                    query.bind(f)
                } else if s.trim().is_empty() {
                    query.bind(None::<f64>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("real") || type_str.contains("float4") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_f64().map(|v| v as f32)),
            serde_json::Value::String(s) => {
                if let Ok(f) = s.trim().parse::<f32>() {
                    query.bind(f)
                } else if s.trim().is_empty() {
                    query.bind(None::<f32>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("numeric") || type_str.contains("decimal") {
        match val {
            serde_json::Value::Number(n) => {
                if let Ok(dec) = bigdecimal::BigDecimal::from_str(&n.to_string()) {
                    query.bind(dec)
                } else {
                    query.bind(n.as_f64())
                }
            }
            serde_json::Value::String(s) => {
                if let Ok(dec) = bigdecimal::BigDecimal::from_str(s.trim()) {
                    query.bind(dec)
                } else if s.trim().is_empty() {
                    query.bind(None::<bigdecimal::BigDecimal>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("date") && !type_str.contains("time") {
        match val {
            serde_json::Value::String(s) => {
                let trimmed = s.trim();
                if let Ok(d) = chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                    query.bind(d)
                } else if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                    query.bind(dt.date_naive())
                } else if trimmed.is_empty() {
                    query.bind(None::<chrono::NaiveDate>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("timestamp with time zone") || type_str.contains("timestamptz") {
        match val {
            serde_json::Value::String(s) => {
                let trimmed = s.trim();
                if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                    query.bind(dt.with_timezone(&chrono::Utc))
                } else if let Ok(dt) =
                    chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S")
                {
                    query.bind(chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(
                        dt,
                        chrono::Utc,
                    ))
                } else if trimmed.is_empty() {
                    query.bind(None::<chrono::DateTime<chrono::Utc>>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("timestamp") {
        match val {
            serde_json::Value::String(s) => {
                let trimmed = s.trim();
                if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S")
                {
                    query.bind(dt)
                } else if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                    query.bind(dt.naive_utc())
                } else if trimmed.is_empty() {
                    query.bind(None::<chrono::NaiveDateTime>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("json") {
        match val {
            serde_json::Value::String(s) => {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(s) {
                    query.bind(sqlx::types::Json(parsed))
                } else {
                    query.bind(sqlx::types::Json(val.clone()))
                }
            }
            serde_json::Value::Array(_) | serde_json::Value::Object(_) => {
                query.bind(sqlx::types::Json(val.clone()))
            }
            _ => query.bind(sqlx::types::Json(val.clone())),
        }
    } else if type_str.contains("char")
        || type_str.contains("text")
        || type_str.contains("citext")
        || type_str.contains("name")
    {
        // String columns: ALWAYS bind as String! NEVER parse as UUID or Date!
        match val {
            serde_json::Value::String(s) => query.bind(s),
            serde_json::Value::Bool(b) => query.bind(b.to_string()),
            serde_json::Value::Number(n) => query.bind(n.to_string()),
            serde_json::Value::Array(a) => query.bind(serde_json::to_string(a).unwrap_or_default()),
            serde_json::Value::Object(o) => {
                query.bind(serde_json::to_string(o).unwrap_or_default())
            }
            serde_json::Value::Null => query.bind(None::<String>),
        }
    } else {
        // Fallback (when column type is unknown or not provided):
        // Treat strings as String without guessing UUID or Date!
        match val {
            serde_json::Value::Null => query.bind(None::<String>),
            serde_json::Value::Bool(b) => query.bind(*b),
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    query.bind(i)
                } else if let Some(f) = n.as_f64() {
                    query.bind(f)
                } else {
                    query.bind(n.to_string())
                }
            }
            serde_json::Value::String(s) => query.bind(s),
            serde_json::Value::Array(a) => query.bind(serde_json::to_string(a).unwrap_or_default()),
            serde_json::Value::Object(o) => {
                query.bind(serde_json::to_string(o).unwrap_or_default())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn batch_namespace_is_independent_of_the_selected_schema() {
        let driver = PostgresDriver {
            pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db")
                .unwrap_or_else(|e| panic!("lazy pool: {e}")),
            schema: std::sync::RwLock::new("other".into()),
            type_cache: std::sync::RwLock::new(HashMap::new()),
        };
        assert_eq!(
            driver.resolve_batch_table("table.with.dot", Some("schema.with.dot")),
            ("schema.with.dot".to_string(), "table.with.dot")
        );
        driver.set_database("third").await.unwrap();
        assert_eq!(
            driver.resolve_batch_table("users", Some("original")),
            ("original".to_string(), "users")
        );
        assert_eq!(
            driver.resolve_batch_table("users", None),
            ("third".to_string(), "users")
        );
    }

    #[tokio::test]
    async fn preview_reads_the_schema_that_apply_writes() {
        let driver = PostgresDriver {
            pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db")
                .unwrap_or_else(|e| panic!("lazy pool: {e}")),
            schema: std::sync::RwLock::new("sales".into()),
            type_cache: std::sync::RwLock::new(HashMap::new()),
        };
        assert_eq!(driver.qualified_table_sql("users"), "\"sales\".\"users\"");
        assert_eq!(
            driver.qualified_table_sql("audit.users"),
            "\"audit\".\"users\""
        );
        assert_eq!(
            driver.qualified_table_sql("\"we\"\"ird\""),
            "\"sales\".\"we\"\"\"\"ird\""
        );
    }

    #[test]
    fn expected_predicates_are_null_safe_numbered_and_quoted() {
        assert_eq!(expected_predicates(&[], 3), "");
        assert_eq!(
            expected_predicates(
                &[
                    ("status", Some("text")),
                    ("owner\"id", Some("uuid")),
                    ("payload", Some("json")),
                    ("meta", Some("jsonb")),
                    ("doc", Some("xml")),
                    ("coords", Some("point")),
                ],
                3
            ),
            " AND \"status\" IS NOT DISTINCT FROM $3 \
             AND \"owner\"\"id\" IS NOT DISTINCT FROM $4::uuid \
             AND \"payload\"::jsonb IS NOT DISTINCT FROM $5::jsonb \
             AND \"meta\" IS NOT DISTINCT FROM $6 \
             AND \"doc\"::text IS NOT DISTINCT FROM $7::text \
             AND \"coords\"::text IS NOT DISTINCT FROM $8::text"
        );
    }

    #[test]
    fn build_batch_update_sql_casts_json_expected_column_to_jsonb() {
        let mut values = serde_json::Map::new();
        values.insert("payload".into(), serde_json::json!({"a": 2}));
        let mut expected = serde_json::Map::new();
        expected.insert("payload".into(), serde_json::json!({"a": 1}));

        let upd = crate::model::UpdateRowInput {
            table: "events".into(),
            namespace: Some("public".into()),
            pk_column: "id".into(),
            pk_value: serde_json::json!(1),
            values,
            expected,
        };
        let col_types = HashMap::from([
            ("id".to_string(), "integer".to_string()),
            ("payload".to_string(), "json".to_string()),
        ]);

        let sql = build_batch_update_sql("\"public\".\"events\"", &upd, &col_types);
        assert_eq!(
            sql,
            "UPDATE \"public\".\"events\" SET \"payload\" = $1 WHERE \"id\" = $2 AND \"payload\"::jsonb IS NOT DISTINCT FROM $3::jsonb"
        );

        let mut query = sqlx::query(&sql);
        for (col, val) in &upd.values {
            query = bind_postgres_value_typed(query, val, col_types.get(col).map(String::as_str));
        }
        query = bind_postgres_value_typed(
            query,
            &upd.pk_value,
            col_types.get(&upd.pk_column).map(String::as_str),
        );
        for (col, val) in &upd.expected {
            query = bind_postgres_value_typed(query, val, col_types.get(col).map(String::as_str));
        }
    }

    use super::*;

    #[test]
    fn test_bind_postgres_value_typed_varchar_with_uuid_string() {
        let val = serde_json::json!("550e8400-e29b-41d4-a716-446655440000");
        let query = sqlx::query("SELECT $1");
        // Binding to a VARCHAR column must not panic and must succeed
        let _ = bind_postgres_value_typed(query, &val, Some("character varying"));
    }

    #[test]
    fn test_bind_postgres_value_typed_uuid() {
        let val = serde_json::json!("550e8400-e29b-41d4-a716-446655440000");
        let query = sqlx::query("SELECT $1");
        let _ = bind_postgres_value_typed(query, &val, Some("uuid"));
    }

    #[test]
    fn test_bind_postgres_value_typed_nulls() {
        let val = serde_json::Value::Null;
        for type_name in &[
            "uuid",
            "character varying",
            "integer",
            "boolean",
            "timestamp with time zone",
            "jsonb",
            "numeric",
            "date",
        ] {
            let query = sqlx::query("SELECT $1");
            let _ = bind_postgres_value_typed(query, &val, Some(type_name));
        }
    }

    #[test]
    fn test_bind_postgres_value_typed_numbers_and_bools() {
        let num_val = serde_json::json!(42);
        let bool_val = serde_json::json!(true);
        let str_bool = serde_json::json!("true");
        let str_num = serde_json::json!("12345");

        let q1 = sqlx::query("SELECT $1");
        let _ = bind_postgres_value_typed(q1, &num_val, Some("integer"));

        let q2 = sqlx::query("SELECT $1");
        let _ = bind_postgres_value_typed(q2, &bool_val, Some("boolean"));

        let q3 = sqlx::query("SELECT $1");
        let _ = bind_postgres_value_typed(q3, &str_bool, Some("boolean"));

        let q4 = sqlx::query("SELECT $1");
        let _ = bind_postgres_value_typed(q4, &str_num, Some("bigint"));
    }

    #[tokio::test]
    async fn interleaved_and_concurrent_namespace_resolution_preserves_special_schema_names() {
        let driver = std::sync::Arc::new(PostgresDriver {
            pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db")
                .unwrap_or_else(|e| panic!("lazy pool: {e}")),
            schema: std::sync::RwLock::new("public".into()),
            type_cache: std::sync::RwLock::new(HashMap::new()),
        });

        // Interleaved resolution between tabs in "sales", "schema.with.dot", and "we\"ird"
        assert_eq!(driver.effective_schema(Some("sales")), "sales");
        assert_eq!(
            driver.effective_schema(Some("schema.with.dot")),
            "schema.with.dot"
        );
        assert_eq!(driver.effective_schema(None), "public");

        // When explicit namespace is provided, dots inside the table name are NOT split as schema.table
        assert_eq!(
            driver.resolve_table_in("events.v2", Some("schema.with.dot")),
            ("schema.with.dot".to_string(), "events.v2")
        );
        assert_eq!(
            driver.qualified_table_sql_in("events.v2", Some("schema.with.dot")),
            "\"schema.with.dot\".\"events.v2\""
        );
        // Quoted schema.table passed by frontend qualifyTable with an explicit namespace preserves the schema
        assert_eq!(
            driver.resolve_table_in("\"schema.with.dot\".\"events.v2\"", Some("schema.with.dot")),
            ("schema.with.dot".to_string(), "events.v2")
        );
        // Search path SQL quotes special characters safely
        assert_eq!(
            PostgresDriver::search_path_set_sql("schema.with.dot"),
            Some("SET search_path TO \"schema.with.dot\", \"public\"".to_string())
        );
        assert_eq!(
            PostgresDriver::search_path_set_sql("we\"ird"),
            Some("SET search_path TO \"we\"\"ird\", \"public\"".to_string())
        );

        // Concurrent tasks resolving different namespaces while selected_schema changes
        let mut handles = Vec::new();
        for idx in 0..8 {
            let d = std::sync::Arc::clone(&driver);
            handles.push(tokio::spawn(async move {
                let ns = if idx % 2 == 0 {
                    "schema.with.dot"
                } else {
                    "tenant_b"
                };
                let (resolved_schema, resolved_table) =
                    d.resolve_table_in("orders.daily", Some(ns));
                assert_eq!(resolved_schema, ns);
                assert_eq!(resolved_table, "orders.daily");
                let sql = d.qualified_table_sql_in("orders.daily", Some(ns));
                assert_eq!(sql, format!("\"{}\".\"orders.daily\"", ns));
            }));
        }
        driver.set_database("mutated_default").await.unwrap();
        for h in handles {
            h.await.unwrap();
        }
        assert_eq!(
            driver.current_namespace(),
            Some("mutated_default".to_string())
        );
    }
}

// Live integration test against a real Postgres. Gated on TOOLSQL_TEST_PG=1 so the
// normal `cargo test` run (no DB) skips it. Run with:
//   TOOLSQL_TEST_PG=1 cargo test postgres_live -- --nocapture
#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod live_tests {
    use crate::drivers::connect;
    use crate::model::ConnectionConfig;

    fn demo_config() -> ConnectionConfig {
        ConnectionConfig {
            id: "live".into(),
            name: "demo".into(),
            db_type: "postgres".into(),
            host: "localhost".into(),
            port: 5432,
            database: "toolsql_demo".into(),
            username: "postgres".into(),
            password: "postgres".into(),
            connection_string: String::new(),
            ssh_tunnel: None,
            ssl: None,
            advanced: None,
            schema_filter: None,
            group: None,
        }
    }

    #[tokio::test]
    async fn postgres_live_all_functions() {
        if std::env::var("TOOLSQL_TEST_PG").is_err() {
            eprintln!("SKIP postgres_live_all_functions (set TOOLSQL_TEST_PG=1 to run)");
            return;
        }

        // connect (factory)
        let driver = connect(&demo_config()).await.expect("connect failed");
        eprintln!("[OK] connect            -> Arc<dyn Driver>");

        // ping
        driver.ping().await.expect("ping failed");
        eprintln!("[OK] ping               -> healthy");

        // list_databases (known: postgres driver returns empty)
        let dbs = driver
            .list_databases()
            .await
            .expect("list_databases failed");
        eprintln!(
            "[OK] list_databases     -> {} entries (postgres returns [])",
            dbs.len()
        );

        // list_tables
        let tables = driver.list_tables().await.expect("list_tables failed");
        let names: Vec<&str> = tables.iter().map(|t| t.name.as_str()).collect();
        eprintln!("[OK] list_tables        -> {:?}", names);
        assert!(
            names.contains(&"users") && names.contains(&"orders"),
            "expected users+orders"
        );
        assert!(
            !names.contains(&"active_users"),
            "view must be excluded (BASE TABLE only)"
        );

        // describe_table
        let cols = driver
            .describe_table("users")
            .await
            .expect("describe_table failed");
        eprintln!("[OK] describe_table     -> {} columns", cols.len());
        let id = cols.iter().find(|c| c.name == "id").expect("id column");
        assert!(id.is_pk, "id must be PK");
        let email = cols
            .iter()
            .find(|c| c.name == "email")
            .expect("email column");
        assert!(!email.nullable, "email must be NOT NULL");
        let full_name = cols
            .iter()
            .find(|c| c.name == "full_name")
            .expect("full_name column");
        assert!(full_name.nullable, "full_name must be nullable");
        for c in &cols {
            eprintln!(
                "       - {:<12} {:<14} pk={} null={}",
                c.name, c.data_type, c.is_pk, c.nullable
            );
        }

        // list_indexes
        let idx = driver
            .list_indexes("users")
            .await
            .expect("list_indexes failed");
        eprintln!("[OK] list_indexes       -> {} indexes", idx.len());
        assert!(
            idx.iter().any(|i| i.is_unique),
            "expected at least one unique index"
        );
        for i in &idx {
            eprintln!(
                "       - {:<22} unique={} type={}",
                i.name, i.is_unique, i.index_type
            );
        }

        // run_query (SELECT)
        let res = driver
            .run_query("SELECT id, email, full_name, is_active, balance FROM users ORDER BY id")
            .await
            .expect("select failed");
        eprintln!(
            "[OK] run_query SELECT   -> {} cols, {} rows",
            res.columns.len(),
            res.rows.len()
        );
        assert_eq!(res.rows.len(), 3, "expected 3 user rows");
        assert!(res.columns.contains(&"email".to_string()));
        let email_idx = res.column_index("email").expect("email column");
        let name_idx = res.column_index("full_name").expect("full_name column");
        let grace = res
            .rows
            .iter()
            .find(|r| r[email_idx] == serde_json::json!("grace@example.com"))
            .expect("grace row");
        assert!(
            grace[name_idx].is_null(),
            "grace.full_name must serialize as null"
        );

        // Duplicate column names survive positionally (P4 regression guard)
        let dup = driver
            .run_query("SELECT 1 AS id, 2 AS id")
            .await
            .expect("duplicate-column select failed");
        assert_eq!(dup.columns, vec!["id".to_string(), "id".to_string()]);
        assert_eq!(
            dup.rows,
            vec![vec![serde_json::json!(1), serde_json::json!(2)]]
        );

        // run_query (DML -> rows_affected)
        let upd = driver
            .run_query("UPDATE users SET is_active = true WHERE id = 3")
            .await
            .expect("update failed");
        eprintln!(
            "[OK] run_query UPDATE   -> rows_affected={:?}",
            upd.rows_affected
        );
        assert_eq!(upd.rows_affected, Some(1));

        eprintln!("\nALL POSTGRES DRIVER FUNCTIONS PASSED");
    }

    #[tokio::test]
    async fn postgres_live_interleaved_namespaces_with_special_schema() {
        if std::env::var("TOOLSQL_TEST_PG").is_err() {
            eprintln!(
                "SKIP postgres_live_interleaved_namespaces_with_special_schema (set TOOLSQL_TEST_PG=1 to run)"
            );
            return;
        }

        let driver = connect(&demo_config()).await.expect("connect failed");
        driver
            .run_query("CREATE SCHEMA IF NOT EXISTS \"schema.with.dot\"")
            .await
            .expect("create special schema");
        driver
            .run_query_in(
                Some("schema.with.dot"),
                "CREATE TABLE IF NOT EXISTS items (id INT PRIMARY KEY, label TEXT NOT NULL)",
            )
            .await
            .expect("create items table in special schema");

        // Interleave queries across "public" and "schema.with.dot" without calling set_database
        let tables_special = driver
            .list_tables_in(Some("schema.with.dot"))
            .await
            .expect("list_tables_in special schema");
        assert!(tables_special.iter().any(|t| t.name == "items"));

        let tables_public = driver
            .list_tables_in(Some("public"))
            .await
            .expect("list_tables_in public");
        assert!(tables_public.iter().any(|t| t.name == "users"));

        let cols_special = driver
            .describe_table_in(Some("schema.with.dot"), "items")
            .await
            .expect("describe_table_in special schema");
        assert_eq!(cols_special.len(), 2);

        driver
            .run_query("DROP SCHEMA IF EXISTS \"schema.with.dot\" CASCADE")
            .await
            .expect("cleanup special schema");
    }

    #[tokio::test]
    async fn postgres_live_batch_edit_json_column_with_expected() {
        if std::env::var("TOOLSQL_TEST_PG").is_err() {
            eprintln!(
                "SKIP postgres_live_batch_edit_json_column_with_expected (set TOOLSQL_TEST_PG=1 to run)"
            );
            return;
        }

        let driver = connect(&demo_config()).await.expect("connect failed");
        driver
            .run_query(
                "CREATE TABLE IF NOT EXISTS json_batch_test (id INT PRIMARY KEY, payload JSON, meta JSONB)",
            )
            .await
            .expect("create json_batch_test table");
        driver
            .run_query("TRUNCATE TABLE json_batch_test")
            .await
            .expect("truncate json_batch_test");
        driver
            .run_query(
                "INSERT INTO json_batch_test (id, payload, meta) VALUES (1, '{\"a\":1}', '{\"b\":2}')",
            )
            .await
            .expect("seed json_batch_test");

        let mut values = serde_json::Map::new();
        values.insert("payload".into(), serde_json::json!({"a": 2}));
        let mut expected = serde_json::Map::new();
        expected.insert("payload".into(), serde_json::json!({"a": 1}));

        let res = driver
            .apply_batch_edits(crate::model::BatchEditInput {
                table: "json_batch_test".into(),
                namespace: Some("public".into()),
                updates: vec![crate::model::UpdateRowInput {
                    table: "json_batch_test".into(),
                    namespace: Some("public".into()),
                    pk_column: "id".into(),
                    pk_value: serde_json::json!(1),
                    values: values.clone(),
                    expected: expected.clone(),
                }],
                inserts: vec![],
                deletes: vec![],
            })
            .await
            .expect("apply_batch_edits on json column with expected should succeed");
        assert_eq!(res.rows_affected, Some(1));

        // Stale expected value should fail and roll back
        let stale_err = driver
            .apply_batch_edits(crate::model::BatchEditInput {
                table: "json_batch_test".into(),
                namespace: Some("public".into()),
                updates: vec![crate::model::UpdateRowInput {
                    table: "json_batch_test".into(),
                    namespace: Some("public".into()),
                    pk_column: "id".into(),
                    pk_value: serde_json::json!(1),
                    values,
                    expected,
                }],
                inserts: vec![],
                deletes: vec![],
            })
            .await
            .err()
            .expect("stale expected on json column must fail");
        assert!(stale_err.0.contains("changed since the preview"));

        driver
            .run_query("DROP TABLE IF EXISTS json_batch_test")
            .await
            .expect("cleanup json_batch_test");
    }
}
