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

async fn describe_table_on_connection(
    conn: &mut sqlx::MySqlConnection,
    table: &str,
) -> Result<Vec<ColumnInfo>, AppError> {
    describe_table_on_connection_in(conn, None, table).await
}

async fn describe_table_on_connection_in(
    conn: &mut sqlx::MySqlConnection,
    namespace: Option<&str>,
    table: &str,
) -> Result<Vec<ColumnInfo>, AppError> {
    let rows = sqlx::query(
        "SELECT column_name, column_type, is_nullable, column_key \
             FROM information_schema.columns \
             WHERE table_schema = COALESCE(?, DATABASE()) AND table_name = ? \
             ORDER BY ordinal_position",
    )
    .bind(namespace)
    .bind(table)
    .fetch_all(&mut *conn)
    .await?;
    rows.into_iter()
        .map(|row| {
            let name = row_string(&row, 0)?;
            let data_type = row_string(&row, 1)?;
            let nullable = row_string(&row, 2)?;
            let key = row_string(&row, 3)?;
            Ok(ColumnInfo {
                name,
                data_type,
                nullable: nullable.eq_ignore_ascii_case("YES"),
                is_pk: key.eq_ignore_ascii_case("PRI"),
            })
        })
        .collect()
}

async fn first_mysql_warning(conn: &mut sqlx::MySqlConnection) -> Result<Option<String>, AppError> {
    let warnings = conn.fetch_all("SHOW WARNINGS LIMIT 1").await?;
    warnings
        .first()
        .map(|row| row_string(row, 2).map_err(AppError::from))
        .transpose()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MySqlColumnType {
    Bool,
    TinyInt,
    SmallInt,
    Int,
    BigInt,
    BigIntUnsigned,
    Float,
    Double,
    Decimal,
    Date,
    Time,
    DateTime,
    Json,
    Text,
    Bytes,
    Unknown,
}

fn classify_mysql_type(name: &str) -> MySqlColumnType {
    match name.to_uppercase().as_str() {
        "BOOLEAN" | "BOOL" => MySqlColumnType::Bool,
        "TINYINT" => MySqlColumnType::TinyInt,
        "SMALLINT" | "YEAR" => MySqlColumnType::SmallInt,
        "INT" | "INTEGER" | "MEDIUMINT" => MySqlColumnType::Int,
        "BIGINT" => MySqlColumnType::BigInt,
        "BIGINT UNSIGNED" => MySqlColumnType::BigIntUnsigned,
        "FLOAT" => MySqlColumnType::Float,
        "DOUBLE" => MySqlColumnType::Double,
        "DECIMAL" | "NUMERIC" => MySqlColumnType::Decimal,
        "DATE" => MySqlColumnType::Date,
        "TIME" => MySqlColumnType::Time,
        "DATETIME" | "TIMESTAMP" => MySqlColumnType::DateTime,
        "JSON" => MySqlColumnType::Json,
        "VARCHAR" | "CHAR" | "TEXT" | "MEDIUMTEXT" | "LONGTEXT" | "TINYTEXT" | "ENUM" | "SET" => {
            MySqlColumnType::Text
        }
        "BINARY" | "VARBINARY" | "TINYBLOB" | "BLOB" | "MEDIUMBLOB" | "LONGBLOB" => {
            MySqlColumnType::Bytes
        }
        _ => MySqlColumnType::Unknown,
    }
}

/// Converts a MySQL binary cell (`VARBINARY`/`BLOB`/`BINARY`) to a JSON `String`.
/// Valid UTF-8 bytes become a plain string (covering MySQL 8.0+ `information_schema`,
/// `SHOW` outputs, `GROUP_CONCAT`, and `*_bin` collated strings); arbitrary binary
/// data is formatted as a `0x...` hex literal so it never silently degrades to `Null`.
#[must_use]
fn bytes_to_json_value(bytes: Vec<u8>) -> Value {
    match String::from_utf8(bytes) {
        Ok(s) => Value::String(s),
        Err(err) => {
            let raw = err.into_bytes();
            let mut hex = String::with_capacity(2 + raw.len() * 2);
            hex.push_str("0x");
            for b in raw {
                use std::fmt::Write as _;
                let _ = write!(hex, "{b:02x}");
            }
            Value::String(hex)
        }
    }
}

/// Decodes a non-null string column at `idx`, falling back to `Vec<u8>` (UTF-8 lossy)
/// when MySQL 8.0+ returns metadata/system columns with binary collation (`VARBINARY`/`BLOB`).
/// Secondary-index listing for `describe_schema`. `expr_sql` renders a functional key part;
/// prefix lengths are rendered as `col(N)` so they are never mistaken for plain columns.
fn mysql_index_query(expr_sql: &str) -> String {
    format!(
        "SELECT s.TABLE_NAME, s.INDEX_NAME, \
         GROUP_CONCAT(CONCAT(COALESCE(s.COLUMN_NAME, {expr_sql}), \
           IF(s.SUB_PART IS NULL, '', CONCAT('(', s.SUB_PART, ')'))) \
           ORDER BY s.SEQ_IN_INDEX SEPARATOR ', '), \
         MIN(s.NON_UNIQUE), MIN(s.INDEX_TYPE) \
         FROM information_schema.STATISTICS s \
         JOIN information_schema.TABLES t \
           ON s.TABLE_SCHEMA = t.TABLE_SCHEMA AND s.TABLE_NAME = t.TABLE_NAME \
         WHERE s.TABLE_SCHEMA = DATABASE() \
           AND t.TABLE_TYPE = 'BASE TABLE' \
           AND s.INDEX_NAME <> 'PRIMARY' \
         GROUP BY s.TABLE_NAME, s.INDEX_NAME \
         ORDER BY s.TABLE_NAME, s.INDEX_NAME"
    )
}

fn row_string(row: &sqlx::mysql::MySqlRow, idx: usize) -> Result<String, sqlx::Error> {
    row.try_get::<String, _>(idx).or_else(|_| {
        row.try_get::<Vec<u8>, _>(idx)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
    })
}

/// Decodes an optional string column at `idx`, falling back to `Option<Vec<u8>>` (UTF-8 lossy)
/// when MySQL 8.0+ returns metadata/system columns with binary collation (`VARBINARY`/`BLOB`).
fn row_opt_string(row: &sqlx::mysql::MySqlRow, idx: usize) -> Result<Option<String>, sqlx::Error> {
    row.try_get::<Option<String>, _>(idx).or_else(|_| {
        row.try_get::<Option<Vec<u8>>, _>(idx)
            .map(|opt| opt.map(|b| String::from_utf8_lossy(&b).into_owned()))
    })
}

/// Decodes an integer column at `idx` across signed/unsigned/decimal representations.
fn row_i64(row: &sqlx::mysql::MySqlRow, idx: usize) -> Result<i64, sqlx::Error> {
    row.try_get::<i64, _>(idx)
        .or_else(|_| row.try_get::<u64, _>(idx).map(|n| n as i64))
        .or_else(|_| row.try_get::<i32, _>(idx).map(i64::from))
        .or_else(|_| row.try_get::<u32, _>(idx).map(i64::from))
        .or_else(|_| row_string(row, idx).map(|s| s.trim().parse::<i64>().unwrap_or(0)))
}

/// Decodes an optional unsigned integer column at `idx` (e.g. `information_schema.TABLES.TABLE_ROWS`).
fn row_opt_u64(row: &sqlx::mysql::MySqlRow, idx: usize) -> Result<Option<u64>, sqlx::Error> {
    row.try_get::<Option<u64>, _>(idx).or_else(|_| {
        row.try_get::<Option<i64>, _>(idx)
            .map(|opt| opt.map(|n| n.max(0) as u64))
    })
}

fn decode_mysql_cell_fallback(row: &sqlx::mysql::MySqlRow, i: usize) -> Value {
    row.try_get::<Option<String>, _>(i)
        .map(|v| v.map_or(Value::Null, Value::String))
        .or_else(|_| {
            row.try_get::<Option<i64>, _>(i)
                .map(|v| v.map_or(Value::Null, |n| json!(n)))
        })
        .or_else(|_| {
            row.try_get::<Option<u64>, _>(i)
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
            row.try_get::<Option<chrono::NaiveDateTime>, _>(i)
                .map(|v| v.map_or(Value::Null, |dt| Value::String(dt.to_string())))
        })
        .or_else(|_| {
            row.try_get::<Option<chrono::NaiveDate>, _>(i)
                .map(|v| v.map_or(Value::Null, |d| Value::String(d.to_string())))
        })
        .or_else(|_| {
            row.try_get::<Option<chrono::NaiveTime>, _>(i)
                .map(|v| v.map_or(Value::Null, |t| Value::String(t.to_string())))
        })
        .or_else(|_| {
            row.try_get::<Option<bigdecimal::BigDecimal>, _>(i)
                .map(|v| v.map_or(Value::Null, |n| Value::String(n.to_string())))
        })
        .or_else(|_| {
            row.try_get::<Option<sqlx::types::Json<serde_json::Value>>, _>(i)
                .map(|v| v.map_or(Value::Null, |j| j.0))
        })
        .or_else(|_| {
            row.try_get::<Option<Vec<u8>>, _>(i)
                .map(|v| v.map_or(Value::Null, bytes_to_json_value))
        })
        .unwrap_or(Value::Null)
}

fn decode_mysql_cell(row: &sqlx::mysql::MySqlRow, i: usize, col_type: MySqlColumnType) -> Value {
    let res = match col_type {
        MySqlColumnType::Bool => row
            .try_get::<Option<bool>, _>(i)
            .map(|v| v.map_or(Value::Null, Value::Bool)),
        MySqlColumnType::TinyInt => row
            .try_get::<Option<i8>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n)))
            .or_else(|_| {
                row.try_get::<Option<bool>, _>(i)
                    .map(|v| v.map_or(Value::Null, Value::Bool))
            }),
        MySqlColumnType::SmallInt => row
            .try_get::<Option<i16>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        MySqlColumnType::Int => row
            .try_get::<Option<i32>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n)))
            .or_else(|_| {
                row.try_get::<Option<u32>, _>(i)
                    .map(|v| v.map_or(Value::Null, |n| json!(n)))
            }),
        MySqlColumnType::BigInt => row
            .try_get::<Option<i64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n)))
            .or_else(|_| {
                row.try_get::<Option<u64>, _>(i)
                    .map(|v| v.map_or(Value::Null, |n| json!(n)))
            }),
        MySqlColumnType::BigIntUnsigned => row
            .try_get::<Option<u64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n)))
            .or_else(|_| {
                row.try_get::<Option<i64>, _>(i)
                    .map(|v| v.map_or(Value::Null, |n| json!(n)))
            }),
        MySqlColumnType::Float => row
            .try_get::<Option<f32>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n as f64))),
        MySqlColumnType::Double => row
            .try_get::<Option<f64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        MySqlColumnType::Decimal => row
            .try_get::<Option<bigdecimal::BigDecimal>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| Value::String(n.to_string()))),
        MySqlColumnType::Date => row
            .try_get::<Option<chrono::NaiveDate>, _>(i)
            .map(|v| v.map_or(Value::Null, |d| Value::String(d.to_string()))),
        MySqlColumnType::Time => row
            .try_get::<Option<chrono::NaiveTime>, _>(i)
            .map(|v| v.map_or(Value::Null, |t| Value::String(t.to_string()))),
        MySqlColumnType::DateTime => row
            .try_get::<Option<chrono::NaiveDateTime>, _>(i)
            .map(|v| v.map_or(Value::Null, |dt| Value::String(dt.to_string())))
            .or_else(|_| {
                row.try_get::<Option<chrono::DateTime<chrono::Utc>>, _>(i)
                    .map(|v| v.map_or(Value::Null, |dt| Value::String(dt.to_rfc3339())))
            }),
        MySqlColumnType::Json => row
            .try_get::<Option<sqlx::types::Json<serde_json::Value>>, _>(i)
            .map(|v| v.map_or(Value::Null, |j| j.0)),
        MySqlColumnType::Text => row
            .try_get::<Option<String>, _>(i)
            .map(|v| v.map_or(Value::Null, Value::String)),
        MySqlColumnType::Bytes => row
            .try_get::<Option<Vec<u8>>, _>(i)
            .map(|v| v.map_or(Value::Null, bytes_to_json_value)),
        MySqlColumnType::Unknown => return decode_mysql_cell_fallback(row, i),
    };

    res.unwrap_or_else(|_| decode_mysql_cell_fallback(row, i))
}

/// Quote a MySQL identifier (backtick doubled).
/// ` AND `col` <=> ?` for every expected column (NULL-safe equality).
#[must_use]
fn expected_predicates(cols: &[&str]) -> String {
    cols.iter()
        .map(|name| format!(" AND `{}` <=> ?", name.replace('`', "``")))
        .collect()
}

pub(crate) fn quote_ident(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

pub(crate) fn quote_table_ref(table: &str) -> String {
    if let Some((db, t)) = table.split_once('.') {
        format!(
            "{}.{}",
            quote_ident(db.trim_matches('`')),
            quote_ident(t.trim_matches('`'))
        )
    } else {
        quote_ident(table.trim_matches('`'))
    }
}

pub struct MysqlDriver {
    pub pool: sqlx::MySqlPool,
}

async fn select_schema_on_connection(
    conn: &mut sqlx::MySqlConnection,
    database: &str,
) -> Result<(), AppError> {
    let sql = format!("USE {}", quote_ident(database));
    conn.execute(sql.as_str()).await?;
    Ok(())
}

impl MysqlDriver {
    async fn script_connection(&self) -> Result<sqlx::MySqlConnection, AppError> {
        let timeout: Option<(u64,)> = match sqlx::query_as("SELECT @@SESSION.max_execution_time")
            .fetch_one(&self.pool)
            .await
        {
            Ok(timeout) => Some(timeout),
            Err(sqlx::Error::Database(error))
                if error
                    .try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>()
                    .is_some_and(|error| error.number() == 1193) =>
            {
                None
            }
            Err(error) => return Err(error.into()),
        };
        // Fresh sessions isolate script state but bypass the pool's after_connect hook.
        let mut conn = sqlx::MySqlConnection::connect_with(&self.pool.connect_options()).await?;
        if let Some((timeout,)) = timeout {
            sqlx::query(&format!("SET SESSION max_execution_time = {timeout}"))
                .execute(&mut conn)
                .await?;
        }
        Ok(conn)
    }

    fn schema_script_database(&self, namespace: Option<&str>) -> Result<String, AppError> {
        let options = self.pool.connect_options();
        namespace
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                options
                    .get_database()
                    .filter(|value| !value.trim().is_empty())
            })
            .map(str::to_owned)
            .ok_or_else(|| AppError::new("A specific database is required for schema changes"))
    }

    /// Shared body of `run_query` / `run_read_only_query`. In read-only mode the
    /// statements run inside a read-only transaction that is always rolled back.
    async fn run_statements_checked(
        &self,
        sql: &str,
        read_only: bool,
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
        if !read_only {
            return run_statements(&mut conn, statements, None).await;
        }
        // `Transaction` rolls back on drop, so a cancelled future (e.g. a timeout)
        // cannot return the connection to the pool inside an open transaction.
        let mut tx = conn.begin_with("START TRANSACTION READ ONLY").await?;
        let result = run_statements(&mut tx, statements, None).await;
        // The outcome is already decided; a failed rollback is retried by sqlx on drop.
        tx.rollback().await.ok();
        result
    }
    pub(crate) async fn write_logical_dump_to_writer<W: tokio::io::AsyncWrite + Send + Unpin>(
        &self,
        writer: &mut W,
    ) -> Result<(), AppError> {
        use tokio::io::AsyncWriteExt;

        let header = format!(
            "-- EasyDatabase MySQL Logical Backup\n-- Date: {}\n\n",
            chrono::Utc::now()
        );
        writer
            .write_all(header.as_bytes())
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let tables = self.list_tables().await?;
        let mut conn = self.pool.acquire().await?.detach();
        let _ = sqlx::query("SET SESSION max_execution_time = 0")
            .execute(&mut conn)
            .await;

        for table_info in tables {
            let table = &table_info.name;
            let table_quoted = format!("`{}`", table.replace('`', "``"));

            let struct_header = format!("-- Structure for table {}\n", table_quoted);
            writer
                .write_all(struct_header.as_bytes())
                .await
                .map_err(|e| AppError::new(e.to_string()))?;

            let show_sql = format!("SHOW CREATE TABLE {}", table_quoted);
            let show_res = sqlx::query(&show_sql).fetch_optional(&mut conn).await;

            let mut create_written = false;
            if let Ok(Some(row)) = show_res {
                if let Ok(create_sql) = row_string(&row, 1) {
                    writer
                        .write_all(create_sql.as_bytes())
                        .await
                        .map_err(|e| AppError::new(e.to_string()))?;
                    writer
                        .write_all(b";\n\n")
                        .await
                        .map_err(|e| AppError::new(e.to_string()))?;
                    create_written = true;
                }
            }

            if !create_written {
                let columns = self.describe_table(table).await?;
                let mut col_defs = Vec::new();
                for col in &columns {
                    let nullable_str = if col.nullable { "" } else { " NOT NULL" };
                    let pk_str = if col.is_pk { " PRIMARY KEY" } else { "" };
                    col_defs.push(format!(
                        "    `{}` {}{}{}",
                        col.name.replace('`', "``"),
                        col.data_type,
                        nullable_str,
                        pk_str
                    ));
                }
                let ddl = format!(
                    "CREATE TABLE {} (\n{}\n);\n\n",
                    table_quoted,
                    col_defs.join(",\n")
                );
                writer
                    .write_all(ddl.as_bytes())
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
            }

            let data_header = format!("-- Data for table {}\n", table_quoted);
            writer
                .write_all(data_header.as_bytes())
                .await
                .map_err(|e| AppError::new(e.to_string()))?;

            let select_query = format!("SELECT * FROM {}", table_quoted);
            let describe = (&mut conn).describe(&select_query).await?;
            let columns: Vec<String> = describe
                .columns()
                .iter()
                .map(|c| c.name().to_string())
                .collect();
            let decoders: Vec<MySqlColumnType> = describe
                .columns()
                .iter()
                .map(|c| classify_mysql_type(c.type_info().name()))
                .collect();

            if !columns.is_empty() {
                let col_names = columns
                    .iter()
                    .map(|c| format!("`{}`", c.replace('`', "``")))
                    .collect::<Vec<_>>()
                    .join(", ");

                let mut stream = sqlx::query(&select_query).fetch(&mut conn);
                let mut chunk_buf = String::new();
                let mut rows_in_chunk = 0;

                while let Some(row) = stream.next().await {
                    let row = row?;
                    let values: Vec<String> = (0..columns.len())
                        .map(|i| {
                            let val = decode_mysql_cell(&row, i, decoders[i]);
                            json_to_sql_literal(&val)
                        })
                        .collect();

                    chunk_buf.push_str(&format!(
                        "INSERT INTO {} ({}) VALUES ({});\n",
                        table_quoted,
                        col_names,
                        values.join(", ")
                    ));
                    rows_in_chunk += 1;

                    if rows_in_chunk >= 200 {
                        writer
                            .write_all(chunk_buf.as_bytes())
                            .await
                            .map_err(|e| AppError::new(e.to_string()))?;
                        chunk_buf.clear();
                        rows_in_chunk = 0;
                    }
                }
                drop(stream);

                if !chunk_buf.is_empty() {
                    writer
                        .write_all(chunk_buf.as_bytes())
                        .await
                        .map_err(|e| AppError::new(e.to_string()))?;
                }
            }
            writer
                .write_all(b"\n")
                .await
                .map_err(|e| AppError::new(e.to_string()))?;
        }

        writer
            .flush()
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        sqlx::Connection::close(conn).await?;
        Ok(())
    }
}

/// Runs every statement on `conn`, returning the last result set (or the DML total).
async fn run_statements(
    conn: &mut sqlx::MySqlConnection,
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
                "Stopped before the next statement. Earlier statements may already have completed.",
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
            let mut col_decoders: Vec<MySqlColumnType> = Vec::new();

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
                        .map(|c| classify_mysql_type(c.type_info().name()))
                        .collect();
                }
                let cells: Vec<Value> = col_decoders
                    .iter()
                    .enumerate()
                    .map(|(i, dec)| decode_mysql_cell(&row, i, *dec))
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

#[async_trait]
impl Driver for MysqlDriver {
    fn supports_query_cancellation(&self, _sql: &str, _read_only: bool) -> bool {
        true
    }

    fn query_cancellation_is_cooperative(&self) -> bool {
        true
    }

    async fn run_cancellable_query_in(
        &self,
        _namespace: Option<&str>,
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
            return self.run_statements_checked(sql, read_only).await;
        }
        let mut conn = tokio::select! {
            result = self.pool.acquire() => result?,
            _ = cancel.changed() => return Err(AppError::new("Query stopped before execution.")),
        };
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
        let sql = format!("USE {}", quote_ident(trimmed));
        sqlx::raw_sql(&sql).execute(&self.pool).await?;
        Ok(())
    }

    async fn stream_table(
        &self,
        namespace: Option<&str>,
        table: &str,
        batch_size: usize,
        tx: &ChunkSender,
    ) -> Result<u64, AppError> {
        let sql = match namespace {
            Some(db) => format!("SELECT * FROM {}.{}", quote_ident(db), quote_ident(table)),
            None => format!("SELECT * FROM {}", quote_ident(table)),
        };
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
        let (table_clean, db_name) = if let Some((db, t)) = table.split_once('.') {
            (t.trim_matches('`'), Some(db.trim_matches('`')))
        } else {
            (table.trim_matches('`'), None)
        };

        let est_row = if let Some(db) = db_name {
            sqlx::query(
                "SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
            )
            .bind(db)
            .bind(table_clean)
            .fetch_one(&self.pool)
            .await
        } else {
            sqlx::query(
                "SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
            )
            .bind(table_clean)
            .fetch_one(&self.pool)
            .await
        };

        if let Ok(row) = est_row {
            if let Ok(Some(rows)) = row_opt_u64(&row, 0) {
                if rows > 5000 {
                    return Ok(rows);
                }
            }
        }

        let table_quoted = quote_table_ref(table);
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
        let rows = sqlx::query("SHOW TABLES").fetch_all(&self.pool).await?;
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
        let rows = sqlx::query(
            "SELECT t.table_name, t.table_type, c.column_name \
             FROM information_schema.tables t \
             LEFT JOIN information_schema.columns c \
               ON c.table_schema = t.table_schema AND c.table_name = t.table_name \
             WHERE t.table_schema = DATABASE() \
             ORDER BY t.table_name, c.ordinal_position \
             LIMIT ?",
        )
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
        let mut conn = self.pool.acquire().await?;
        describe_table_on_connection(&mut conn, table).await
    }

    async fn describe_table_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ColumnInfo>, AppError> {
        let mut conn = self.pool.acquire().await?;
        describe_table_on_connection_in(&mut conn, namespace, table).await
    }

    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
        let rows = sqlx::query(
            "SELECT c.TABLE_NAME, c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE, c.COLUMN_KEY \
             FROM information_schema.COLUMNS c \
             JOIN information_schema.TABLES t \
               ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME \
             WHERE c.TABLE_SCHEMA = DATABASE() \
               AND t.TABLE_TYPE = 'BASE TABLE' \
             ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION",
        )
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
            .fetch_all(&self.pool)
            .await
        {
            Ok(rows) => rows,
            Err(_) => {
                sqlx::query(&mysql_index_query("'(expression)'"))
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

        let mut fk_map = self.list_all_foreign_keys().await?;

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
        let rows = sqlx::query(
            "SELECT INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ', '), \
             MIN(NON_UNIQUE) \
             FROM information_schema.STATISTICS \
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? \
             GROUP BY INDEX_NAME",
        )
        .bind(table)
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
             WHERE kcu.TABLE_SCHEMA = DATABASE() AND kcu.TABLE_NAME = ? AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
             GROUP BY kcu.CONSTRAINT_NAME, kcu.REFERENCED_TABLE_NAME, rc.UPDATE_RULE, rc.DELETE_RULE",
        )
        .bind(table)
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
             WHERE kcu.TABLE_SCHEMA = DATABASE() AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
             GROUP BY kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.REFERENCED_TABLE_NAME, rc.UPDATE_RULE, rc.DELETE_RULE",
        )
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

    async fn run_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_statements_checked(sql, false).await
    }

    async fn run_read_only_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_statements_checked(sql, true).await
    }

    async fn run_read_only_query_in(
        &self,
        _namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_statements_checked(sql, true).await
    }

    async fn insert_row(
        &self,
        input: crate::model::InsertRowInput,
    ) -> Result<QueryResult, AppError> {
        let table = &input.table;
        let values = &input.values;

        if values.is_empty() {
            return Err(AppError::new("insert_row requires at least one value"));
        }

        let table_quoted = format!("`{}`", table.replace('`', "``"));
        let columns: Vec<String> = values.keys().cloned().collect();
        let column_list = columns
            .iter()
            .map(|c| format!("`{}`", c.replace('`', "``")))
            .collect::<Vec<_>>()
            .join(", ");
        let placeholders = vec!["?"; columns.len()].join(", ");

        let sql = format!(
            "INSERT INTO {} ({}) VALUES ({})",
            table_quoted, column_list, placeholders
        );

        let mut query = sqlx::query(&sql);
        for col in &columns {
            if let Some(val) = values.get(col) {
                query = bind_mysql_value(query, val);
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
        let mut conn = self.pool.acquire().await?;
        super::row_identity::validate_single_primary_key(
            &input.table,
            &describe_table_on_connection(&mut conn, &input.table).await?,
            [&input.pk_column],
        )?;
        let table = &input.table;
        let pk_column = &input.pk_column;
        let pk_value = &input.pk_value;
        let values = &input.values;

        if values.is_empty() {
            return Err(AppError::new("update_row requires at least one value"));
        }

        let table_quoted = format!("`{}`", table.replace('`', "``"));
        let pk_column_quoted = format!("`{}`", pk_column.replace('`', "``"));

        let set_clauses: Vec<String> = values
            .keys()
            .map(|col| format!("`{}` = ?", col.replace('`', "``")))
            .collect();
        let set_list = set_clauses.join(", ");

        let sql = format!(
            "UPDATE {} SET {} WHERE {} = ?",
            table_quoted, set_list, pk_column_quoted
        );

        let mut query = sqlx::query(&sql);
        for col in values.keys() {
            if let Some(val) = values.get(col) {
                query = bind_mysql_value(query, val);
            }
        }
        query = bind_mysql_value(query, pk_value);

        let result = query.execute(&mut *conn).await?;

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
        let mut conn = self.pool.acquire().await?;
        super::row_identity::validate_single_primary_key(
            &input.table,
            &describe_table_on_connection(&mut conn, &input.table).await?,
            [&input.pk_column],
        )?;
        let table = &input.table;
        let pk_column = &input.pk_column;
        let pk_value = &input.pk_value;

        let table_quoted = format!("`{}`", table.replace('`', "``"));
        let pk_column_quoted = format!("`{}`", pk_column.replace('`', "``"));
        let sql = format!(
            "DELETE FROM {} WHERE {} = ?",
            table_quoted, pk_column_quoted
        );

        let mut query = sqlx::query(&sql);
        query = bind_mysql_value(query, pk_value);

        let result = query.execute(&mut *conn).await?;

        Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(result.rows_affected()),
            execution_log: None,
        })
    }

    async fn apply_batch_edits(&self, input: BatchEditInput) -> Result<QueryResult, AppError> {
        let mut tx = self.pool.begin().await?;
        if !input.updates.is_empty() || !input.deletes.is_empty() {
            super::row_identity::validate_single_primary_key(
                &input.table,
                &describe_table_on_connection(&mut tx, &input.table).await?,
                input
                    .updates
                    .iter()
                    .map(|row| &row.pk_column)
                    .chain(input.deletes.iter().map(|row| &row.pk_column)),
            )?;
        }
        let mut total_affected = 0;

        let table_quoted = format!("`{}`", input.table.replace('`', "``"));

        for upd in input.updates {
            if upd.values.is_empty() {
                continue;
            }
            let pk_column_quoted = format!("`{}`", upd.pk_column.replace('`', "``"));
            let set_clauses: Vec<String> = upd
                .values
                .keys()
                .map(|col| format!("`{}` = ?", col.replace('`', "``")))
                .collect();
            let set_list = set_clauses.join(", ");
            let expected_cols: Vec<&str> = upd.expected.keys().map(String::as_str).collect();
            let sql = format!(
                "UPDATE {} SET {} WHERE {} = ?{}",
                table_quoted,
                set_list,
                pk_column_quoted,
                expected_predicates(&expected_cols)
            );
            let mut query = sqlx::query(&sql);
            for col in upd.values.keys() {
                if let Some(val) = upd.values.get(col) {
                    query = bind_mysql_value(query, val);
                }
            }
            query = bind_mysql_value(query, &upd.pk_value);
            for val in upd.expected.values() {
                query = bind_mysql_value(query, val);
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
                .map(|c| format!("`{}`", c.replace('`', "``")))
                .collect::<Vec<_>>()
                .join(", ");
            let placeholders = vec!["?"; columns.len()].join(", ");
            let sql = format!(
                "INSERT INTO {} ({}) VALUES ({})",
                table_quoted, column_list, placeholders
            );
            let mut query = sqlx::query(&sql);
            for col in &columns {
                if let Some(val) = ins.values.get(col) {
                    query = bind_mysql_value(query, val);
                }
            }
            let r = query.execute(&mut *tx).await?;
            total_affected += r.rows_affected();
        }

        for del in input.deletes {
            let pk_column_quoted = format!("`{}`", del.pk_column.replace('`', "``"));
            let sql = format!(
                "DELETE FROM {} WHERE {} = ?",
                table_quoted, pk_column_quoted
            );
            let mut query = sqlx::query(&sql);
            query = bind_mysql_value(query, &del.pk_value);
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

        let table_quoted = match namespace {
            Some(db) => format!("{}.{}", quote_ident(db), quote_ident(table)),
            None => quote_ident(table),
        };
        let col_list = columns
            .iter()
            .map(|c| format!("`{}`", c.replace('`', "``")))
            .collect::<Vec<_>>()
            .join(", ");

        let mut tx = self.pool.begin().await?;

        let params_per_row = columns.len();
        let max_rows_per_batch = 5000 / params_per_row;
        let max_rows_per_batch = std::cmp::max(1, max_rows_per_batch);

        for chunk in rows.chunks(max_rows_per_batch) {
            let mut sql = format!("INSERT INTO {} ({}) VALUES ", table_quoted, col_list);
            let mut values_parts = Vec::new();

            for _ in chunk {
                let row_placeholder = vec!["?"; params_per_row];
                values_parts.push(format!("({})", row_placeholder.join(", ")));
            }
            sql.push_str(&values_parts.join(", "));

            let mut query = sqlx::query(&sql);
            for row in chunk {
                for val in row {
                    match val {
                        serde_json::Value::Null => {
                            query = query.bind(None::<String>);
                        }
                        serde_json::Value::Bool(b) => {
                            query = query.bind(*b);
                        }
                        serde_json::Value::Number(n) => {
                            if let Some(i) = n.as_i64() {
                                query = query.bind(i);
                            } else if let Some(f) = n.as_f64() {
                                query = query.bind(f);
                            } else {
                                query = query.bind(n.to_string());
                            }
                        }
                        serde_json::Value::String(s) => {
                            query = query.bind(s.clone());
                        }
                        serde_json::Value::Array(a) => {
                            query = query.bind(serde_json::to_string(a).unwrap_or_default());
                        }
                        serde_json::Value::Object(o) => {
                            query = query.bind(serde_json::to_string(o).unwrap_or_default());
                        }
                    }
                }
            }

            query.execute(&mut *tx).await?;
            if let Some(message) = first_mysql_warning(&mut tx).await? {
                return Err(AppError::new(format!(
                    "MySQL reported a warning while inserting a batch: {message}"
                )));
            }
        }

        tx.commit().await?;
        Ok(())
    }

    async fn generate_logical_dump(&self) -> Result<String, AppError> {
        let mut buf = Vec::new();
        self.write_logical_dump_to_writer(&mut buf).await?;
        String::from_utf8(buf).map_err(|e| AppError::new(e.to_string()))
    }

    async fn backup_to_path(&self, output_path: &std::path::Path) -> Result<(), AppError> {
        let cancellation = crate::backup_cancellation::BackupCancellation::default();
        self.backup_to_path_cancellable_in(None, output_path, &cancellation)
            .await
    }

    async fn backup_to_path_cancellable_in(
        &self,
        _namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
    ) -> Result<(), AppError> {
        let file = tokio::fs::File::create(output_path)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        let mut writer = crate::backup_cancellation::CancellableWriter::new(
            tokio::io::BufWriter::new(file),
            cancellation,
        );
        self.write_logical_dump_to_writer(&mut writer).await?;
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
        let total = statements.len();
        if total == 0 {
            return Ok(ScriptOutcome::default());
        }

        let mut conn = self.pool.acquire().await?;
        let mut outcome = ScriptOutcome::default();

        if !continue_on_error {
            let _ = sqlx::query("START TRANSACTION").execute(&mut *conn).await;
        }

        for (i, stmt) in statements.iter().enumerate() {
            let trimmed = stmt.trim();
            if trimmed.is_empty() {
                on_progress(i + 1);
                continue;
            }

            match sqlx::query(trimmed).execute(&mut *conn).await {
                Ok(_) => {}
                Err(e) => {
                    let message = format!("Error at statement {}/{}: {}", i + 1, total, e);
                    if !continue_on_error {
                        let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
                        return Err(AppError::new(format!(
                            "{message}. All changes were rolled back."
                        )));
                    }
                    outcome = outcome.with_error(message);
                }
            }
            on_progress(i + 1);
        }

        if !continue_on_error {
            let _ = sqlx::query("COMMIT").execute(&mut *conn).await;
        }

        Ok(outcome)
    }

    async fn execute_script_in(
        &self,
        namespace: Option<&str>,
        statements: &[String],
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<ScriptOutcome, AppError> {
        let mut outcome = ScriptOutcome::default();
        if crate::restore_cancellation::cancelled(cancellation) {
            return Ok(outcome.cancelled());
        }
        let mut conn = self.script_connection().await?;
        if let Some(database) = namespace.filter(|value| !value.trim().is_empty()) {
            select_schema_on_connection(&mut conn, database).await?;
        }
        let total = statements.len();
        for (i, stmt) in statements.iter().enumerate() {
            if crate::restore_cancellation::cancelled(cancellation) {
                return Ok(outcome.cancelled());
            }
            if i + 1 == total && !crate::restore_cancellation::begin_finish(cancellation) {
                return Ok(outcome.cancelled());
            }
            if let Err(error) = sqlx::query(stmt).execute(&mut conn).await {
                let message = format!("Error at statement {}/{}: {}", i + 1, total, error);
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

/// Convert a JSON value to a SQL literal string (for MySQL).
fn json_to_sql_literal(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => "NULL".to_string(),
        serde_json::Value::Bool(b) => {
            if *b {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => format!("'{}'", escape_sql_string(s)),
        serde_json::Value::Array(arr) => format!(
            "'{}'",
            escape_sql_string(&serde_json::to_string(arr).unwrap_or_default())
        ),
        serde_json::Value::Object(obj) => format!(
            "'{}'",
            escape_sql_string(&serde_json::to_string(obj).unwrap_or_default())
        ),
    }
}

/// Escape backslashes and single quotes in SQL strings.
fn escape_sql_string(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "''")
}

fn bind_mysql_value<'q>(
    query: sqlx::query::Query<'q, sqlx::MySql, sqlx::mysql::MySqlArguments>,
    val: &'q serde_json::Value,
) -> sqlx::query::Query<'q, sqlx::MySql, sqlx::mysql::MySqlArguments> {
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
        serde_json::Value::Object(o) => query.bind(serde_json::to_string(o).unwrap_or_default()),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    #[test]
    fn expected_predicates_are_null_safe_and_quoted() {
        assert_eq!(expected_predicates(&[]), "");
        assert_eq!(
            expected_predicates(&["status", "we`ird"]),
            " AND `status` <=> ? AND `we``ird` <=> ?"
        );
    }

    use super::*;

    #[test]
    fn escape_sql_string_escapes_backslashes_and_quotes() {
        assert_eq!(escape_sql_string(r"a\b'c"), r"a\\b''c");
        assert_eq!(escape_sql_string(r"trailing\"), r"trailing\\");
    }

    #[test]
    fn quote_table_ref_splits_schema_and_table() {
        assert_eq!(quote_table_ref("users"), "`users`");
        assert_eq!(quote_table_ref("mydb.users"), "`mydb`.`users`");
        assert_eq!(quote_table_ref("`my`db`.`us`ers`"), "`my``db`.`us``ers`");
    }

    #[test]
    fn classify_mysql_type_recognizes_binary_and_blob_columns() {
        for ty in [
            "BINARY",
            "VARBINARY",
            "TINYBLOB",
            "BLOB",
            "MEDIUMBLOB",
            "LONGBLOB",
        ] {
            assert_eq!(classify_mysql_type(ty), MySqlColumnType::Bytes);
            assert_eq!(
                classify_mysql_type(&ty.to_lowercase()),
                MySqlColumnType::Bytes
            );
        }
    }

    #[test]
    fn bytes_to_json_value_decodes_utf8_and_hex_fallback() {
        assert_eq!(
            bytes_to_json_value(b"users_table".to_vec()),
            Value::String("users_table".to_string())
        );
        assert_eq!(
            bytes_to_json_value(vec![0xff, 0x00, 0xab]),
            Value::String("0xff00ab".to_string())
        );
    }
}
