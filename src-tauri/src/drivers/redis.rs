use async_trait::async_trait;

#[path = "redis_cancellation.rs"]
mod cancellation;

use crate::drivers::{Driver, ScriptOutcome};
use crate::error::AppError;
use crate::model::{
    ColumnInfo, IndexInfo, QueryResult, RefactorPreview, SchemaInfo, TableInfo, TableListing,
    TableSchemaInfo,
};

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use tokio::sync::Mutex;

/// Keys shown in the explorer; larger keyspaces are reported as truncated.
const EXPLORER_KEY_LIMIT: usize = 1_000;
/// Keys schema compare will read. Comparing a partial keyspace would turn every unscanned
/// key into a phantom ADD/DROP (and a `DEL` in the sync script), so compare refuses instead.
const COMPARE_KEY_LIMIT: usize = 10_000;
const SCAN_BATCH: &str = "500";

struct KeyScan {
    keys: Vec<String>,
    truncated: bool,
}

/// Cursor `SCAN` (non-blocking) that keeps at most `limit` distinct keys. It scans until it
/// has seen more than `limit` keys or the cursor ends, so `truncated` is true only when more
/// than `limit` keys exist and a keyspace of exactly `limit` keys is complete.
async fn scan_keys<C>(conn: &mut C, limit: usize) -> Result<KeyScan, AppError>
where
    C: ::redis::aio::ConnectionLike + Send,
{
    let mut keys = std::collections::BTreeSet::new();
    let mut cursor = "0".to_string();
    loop {
        let (next_cursor, batch): (String, Vec<String>) = ::redis::cmd("SCAN")
            .arg(&cursor)
            .arg("COUNT")
            .arg(SCAN_BATCH)
            .query_async(conn)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        // SCAN may return a key more than once; the set keeps each key once.
        keys.extend(batch);
        cursor = next_cursor;
        if cursor == "0" || keys.len() > limit {
            break;
        }
    }
    let truncated = keys.len() > limit;
    Ok(KeyScan {
        keys: keys.into_iter().take(limit).collect(),
        truncated,
    })
}

pub struct RedisConnection {
    connection: ::redis::aio::MultiplexedConnection,
    // Aborting the driver drops its socket even when a blocking command is in flight.
    task: tokio::task::JoinHandle<()>,
}

impl RedisConnection {
    pub async fn connect(client: &::redis::Client) -> ::redis::RedisResult<Self> {
        let (connection, driver) = client.create_multiplexed_tokio_connection().await?;
        Ok(Self {
            connection,
            task: tokio::spawn(driver),
        })
    }
}

impl Drop for RedisConnection {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl ::redis::aio::ConnectionLike for RedisConnection {
    fn req_packed_command<'a>(
        &'a mut self,
        cmd: &'a ::redis::Cmd,
    ) -> ::redis::RedisFuture<'a, ::redis::Value> {
        self.connection.req_packed_command(cmd)
    }

    fn req_packed_commands<'a>(
        &'a mut self,
        cmd: &'a ::redis::Pipeline,
        offset: usize,
        count: usize,
    ) -> ::redis::RedisFuture<'a, Vec<::redis::Value>> {
        self.connection.req_packed_commands(cmd, offset, count)
    }

    fn get_db(&self) -> i64 {
        self.connection.get_db()
    }
}

pub struct RedisDriver {
    #[allow(dead_code)]
    pub client: ::redis::Client,
    pub manager: Mutex<RedisConnection>,
    pub db_index: std::sync::RwLock<u32>,
    pub current_conn_db: AtomicU32,
    cancellation_identity: std::sync::RwLock<Result<(u64, String, String), String>>,
    cancellation_quarantined: AtomicBool,
}

impl RedisDriver {
    pub async fn new(client: ::redis::Client, mut manager: RedisConnection) -> Self {
        let cancellation_identity = Self::identify_connection(&mut manager).await;
        Self {
            client,
            manager: Mutex::new(manager),
            db_index: std::sync::RwLock::new(0),
            current_conn_db: AtomicU32::new(0),
            cancellation_identity: std::sync::RwLock::new(cancellation_identity),
            cancellation_quarantined: AtomicBool::new(false),
        }
    }

    async fn identify_connection(
        manager: &mut RedisConnection,
    ) -> Result<(u64, String, String), String> {
        let identity = match tokio::time::timeout(
            std::time::Duration::from_secs(5),
            cancellation::identify(manager),
        )
        .await
        {
            Ok(Ok(identity)) => Ok(identity),
            Ok(Err(error)) => Err(error.to_string()),
            Err(_) => Err("Timed out identifying the Redis client".to_string()),
        };
        if let Err(error) = &identity {
            eprintln!("Redis query cancellation is unavailable: {error}");
        }
        identity
    }

    #[allow(clippy::unwrap_used)]
    fn resolve_db_index(&self, namespace: Option<&str>) -> Result<u32, AppError> {
        let fallback = *self.db_index.read().unwrap();
        parse_db_index(namespace, fallback)
    }

    async fn get_connection(
        &self,
        namespace: Option<&str>,
    ) -> Result<tokio::sync::MutexGuard<'_, RedisConnection>, AppError> {
        self.ensure_not_quarantined()?;
        let db = self.resolve_db_index(namespace)?;
        let mut manager = self.manager.lock().await;
        self.ensure_not_quarantined()?;
        self.reconnect_if_closed(&mut manager).await?;
        self.select_database(&mut manager, db).await?;
        Ok(manager)
    }

    async fn reconnect_if_closed(&self, manager: &mut RedisConnection) -> Result<(), AppError> {
        if manager.task.is_finished() {
            let mut replacement = RedisConnection::connect(&self.client)
                .await
                .map_err(|error| AppError::new(format!("Cannot reconnect to Redis: {error}")))?;
            let identity = Self::identify_connection(&mut replacement).await;
            let db = u32::try_from(self.client.get_connection_info().redis.db)
                .map_err(|error| AppError::new(format!("Invalid Redis database index: {error}")))?;
            let mut stored_identity = self
                .cancellation_identity
                .write()
                .map_err(|_| AppError::new("Redis cancellation identity lock is poisoned"))?;
            *manager = replacement;
            *stored_identity = identity;
            self.current_conn_db.store(db, Ordering::Relaxed);
        }
        Ok(())
    }

    fn ensure_not_quarantined(&self) -> Result<(), AppError> {
        if self.cancellation_quarantined.load(Ordering::Acquire) {
            return Err(AppError::new("Redis connection cannot be safely reused after an uncertain stop request. Disconnect and reconnect."));
        }
        Ok(())
    }

    async fn select_database(
        &self,
        manager: &mut RedisConnection,
        db: u32,
    ) -> Result<(), AppError> {
        if self.current_conn_db.load(Ordering::Relaxed) != db {
            let _: () = ::redis::cmd("SELECT")
                .arg(db)
                .query_async(manager)
                .await
                .map_err(|e| AppError::new(e.to_string()))?;
            self.current_conn_db.store(db, Ordering::Relaxed);
        }
        Ok(())
    }
}

fn parse_db_index(namespace: Option<&str>, fallback: u32) -> Result<u32, AppError> {
    match namespace.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ns) => {
            let normalized = ns
                .strip_prefix("db")
                .or_else(|| ns.strip_prefix("DB"))
                .unwrap_or(ns)
                .trim();
            normalized
                .parse::<u32>()
                .map_err(|e| AppError::new(format!("Invalid database index: {e}")))
        }
        None => Ok(fallback),
    }
}

#[async_trait]
impl Driver for RedisDriver {
    fn supports_query_cancellation(&self, sql: &str, _read_only: bool) -> bool {
        self.cancellation_identity
            .read()
            .is_ok_and(|identity| identity.is_ok())
            && !self.cancellation_quarantined.load(Ordering::Acquire)
            && cancellation::supports(sql)
    }

    async fn run_cancellable_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
        _read_only: bool,
        cancel: tokio::sync::watch::Receiver<bool>,
        report_error: std::sync::Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<QueryResult, AppError> {
        cancellation::run(self, namespace, sql, cancel, report_error).await
    }
    fn supports_mcp_write_approval(&self) -> bool {
        true
    }
    #[allow(clippy::unwrap_used)]
    fn current_namespace(&self) -> Option<String> {
        Some(self.db_index.read().unwrap().to_string())
    }

    async fn ping(&self) -> Result<(), AppError> {
        let mut conn = self.get_connection(None).await?;
        let _: String = ::redis::cmd("PING")
            .query_async(&mut *conn)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>, AppError> {
        // Return standard 16 Redis logical databases
        Ok((0..16).map(|i| i.to_string()).collect())
    }

    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
        Ok(vec![])
    }

    async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
        self.list_tables_in(None).await
    }

    async fn list_tables_in(&self, namespace: Option<&str>) -> Result<Vec<TableInfo>, AppError> {
        Ok(self.list_table_listing_in(namespace).await?.tables)
    }

    async fn list_table_listing_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<TableListing, AppError> {
        let mut conn = self.get_connection(namespace).await?;
        let scan = scan_keys(&mut *conn, EXPLORER_KEY_LIMIT).await?;
        Ok(TableListing {
            tables: scan
                .keys
                .into_iter()
                .map(|name| TableInfo { name })
                .collect(),
            truncated: scan.truncated,
        })
    }

    async fn describe_table(&self, table: &str) -> Result<Vec<ColumnInfo>, AppError> {
        self.describe_table_in(None, table).await
    }

    async fn describe_table_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ColumnInfo>, AppError> {
        let mut conn = self.get_connection(namespace).await?;

        let key_type: String = ::redis::cmd("TYPE")
            .arg(table)
            .query_async(&mut *conn)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let ttl: i64 = ::redis::cmd("TTL")
            .arg(table)
            .query_async(&mut *conn)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let size: u64 = match key_type.as_str() {
            "string" => ::redis::cmd("STRLEN")
                .arg(table)
                .query_async(&mut *conn)
                .await
                .unwrap_or(0),
            "hash" => ::redis::cmd("HLEN")
                .arg(table)
                .query_async(&mut *conn)
                .await
                .unwrap_or(0),
            "list" => ::redis::cmd("LLEN")
                .arg(table)
                .query_async(&mut *conn)
                .await
                .unwrap_or(0),
            "set" => ::redis::cmd("SCARD")
                .arg(table)
                .query_async(&mut *conn)
                .await
                .unwrap_or(0),
            "zset" => ::redis::cmd("ZCARD")
                .arg(table)
                .query_async(&mut *conn)
                .await
                .unwrap_or(0),
            _ => 0,
        };

        Ok(vec![
            ColumnInfo {
                name: "Type".to_string(),
                data_type: key_type,
                nullable: false,
                is_pk: false,
            },
            ColumnInfo {
                name: "TTL (seconds)".to_string(),
                data_type: ttl.to_string(),
                nullable: false,
                is_pk: false,
            },
            ColumnInfo {
                name: "Size / Length".to_string(),
                data_type: size.to_string(),
                nullable: false,
                is_pk: false,
            },
        ])
    }

    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
        self.describe_schema_in(None).await
    }

    async fn describe_schema_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<Vec<TableSchemaInfo>, AppError> {
        let mut conn = self.get_connection(namespace).await?;
        let scan = scan_keys(&mut *conn, COMPARE_KEY_LIMIT).await?;
        if scan.truncated {
            return Err(AppError::new(format!(
                "Redis database has more than {COMPARE_KEY_LIMIT} keys; schema compare reads at most {COMPARE_KEY_LIMIT} keys so it cannot compare this keyspace safely"
            )));
        }
        let mut result = Vec::with_capacity(scan.keys.len());

        for key in &scan.keys {
            let key_type: String = ::redis::cmd("TYPE")
                .arg(key)
                .query_async(&mut *conn)
                .await
                .unwrap_or_else(|_| "none".to_string());

            let columns = match key_type.as_str() {
                "string" => {
                    let val: String = ::redis::cmd("GET")
                        .arg(key)
                        .query_async(&mut *conn)
                        .await
                        .unwrap_or_default();
                    let encoded = serde_json::to_string(&val).unwrap_or_default();
                    vec![
                        ColumnInfo {
                            name: "Key".to_string(),
                            data_type: "string".to_string(),
                            nullable: false,
                            is_pk: true,
                        },
                        ColumnInfo {
                            name: "Value".to_string(),
                            data_type: format!("string_val:{encoded}"),
                            nullable: false,
                            is_pk: false,
                        },
                    ]
                }
                "hash" => {
                    let mut pairs: Vec<(String, String)> = ::redis::cmd("HGETALL")
                        .arg(key)
                        .query_async(&mut *conn)
                        .await
                        .unwrap_or_default();
                    pairs.sort_by(|a, b| a.0.cmp(&b.0));
                    let mut cols = Vec::with_capacity(pairs.len() + 1);
                    cols.push(ColumnInfo {
                        name: "Field".to_string(),
                        data_type: "hash".to_string(),
                        nullable: false,
                        is_pk: true,
                    });
                    for (field, val) in pairs.into_iter().take(500) {
                        let encoded = serde_json::to_string(&val).unwrap_or_default();
                        cols.push(ColumnInfo {
                            name: field,
                            data_type: format!("hash_field:{encoded}"),
                            nullable: true,
                            is_pk: false,
                        });
                    }
                    cols
                }
                "set" => {
                    let mut members: Vec<String> = ::redis::cmd("SMEMBERS")
                        .arg(key)
                        .query_async(&mut *conn)
                        .await
                        .unwrap_or_default();
                    members.sort();
                    let mut cols = Vec::with_capacity(members.len() + 1);
                    cols.push(ColumnInfo {
                        name: "Member".to_string(),
                        data_type: "set".to_string(),
                        nullable: false,
                        is_pk: true,
                    });
                    for member in members.into_iter().take(500) {
                        cols.push(ColumnInfo {
                            name: member,
                            data_type: "set_member".to_string(),
                            nullable: true,
                            is_pk: false,
                        });
                    }
                    cols
                }
                "zset" => {
                    let pairs: Vec<(String, String)> = ::redis::cmd("ZRANGE")
                        .arg(key)
                        .arg(0)
                        .arg(499)
                        .arg("WITHSCORES")
                        .query_async(&mut *conn)
                        .await
                        .unwrap_or_default();
                    let mut cols = Vec::with_capacity(pairs.len() + 1);
                    cols.push(ColumnInfo {
                        name: "Member".to_string(),
                        data_type: "zset".to_string(),
                        nullable: false,
                        is_pk: true,
                    });
                    for (member, score) in pairs {
                        cols.push(ColumnInfo {
                            name: member,
                            data_type: format!("zset_score:{score}"),
                            nullable: true,
                            is_pk: false,
                        });
                    }
                    cols
                }
                "list" => {
                    let items: Vec<String> = ::redis::cmd("LRANGE")
                        .arg(key)
                        .arg(0)
                        .arg(499)
                        .query_async(&mut *conn)
                        .await
                        .unwrap_or_default();
                    let mut cols = Vec::with_capacity(items.len() + 1);
                    cols.push(ColumnInfo {
                        name: "Index".to_string(),
                        data_type: "list".to_string(),
                        nullable: false,
                        is_pk: true,
                    });
                    for (idx, val) in items.into_iter().enumerate() {
                        let encoded = serde_json::to_string(&val).unwrap_or_default();
                        cols.push(ColumnInfo {
                            name: idx.to_string(),
                            data_type: format!("list_item:{encoded}"),
                            nullable: true,
                            is_pk: false,
                        });
                    }
                    cols
                }
                _ => continue,
            };

            result.push(TableSchemaInfo {
                table_name: key.clone(),
                columns,
                indexes: Vec::new(),
                foreign_keys: Vec::new(),
            });
        }

        Ok(result)
    }

    async fn get_refactor_preview(
        &self,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        let safe_table = table.replace('\\', "\\\\").replace('"', "\\\"");
        let safe_new = new_name.replace('\\', "\\\\").replace('"', "\\\"");
        let generated_ddl = if let Some(col) = column {
            format!(
                "-- Redis has no column structure, column rename not applicable: {} -> {}",
                col, safe_new
            )
        } else {
            format!("RENAME \"{}\" \"{}\"", safe_table, safe_new)
        };

        Ok(RefactorPreview {
            dependencies: vec![],
            generated_ddl,
        })
    }

    async fn list_indexes(&self, _table: &str) -> Result<Vec<IndexInfo>, AppError> {
        Ok(vec![])
    }

    async fn count_rows(&self, table: &str) -> Result<u64, AppError> {
        self.count_rows_in(None, table).await
    }

    async fn count_rows_in(&self, namespace: Option<&str>, table: &str) -> Result<u64, AppError> {
        self.driver_count_rows_in(namespace, table).await
    }

    #[allow(clippy::unwrap_used)]
    async fn set_database(&self, db: &str) -> Result<(), AppError> {
        self.driver_set_database(db).await
    }

    async fn run_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.driver_run_query(sql).await
    }

    #[allow(clippy::unwrap_used)]
    async fn run_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.driver_run_query_in(namespace, sql).await
    }

    async fn run_read_only_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.driver_run_read_only_query_in(namespace, sql).await
    }

    async fn fetch_table_for_compare(
        &self,
        table: &str,
        _pk_cols: &[String],
        limit: usize,
    ) -> Result<QueryResult, AppError> {
        self.driver_fetch_table_for_compare(table, _pk_cols, limit)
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

    fn is_read_only_query(&self, query: &str) -> bool {
        self.driver_is_read_only_query(query)
    }

    fn split_script_statements(&self, script: &str) -> Vec<String> {
        self.driver_split_script_statements(script)
    }

    async fn clear_table_in(&self, namespace: Option<&str>, table: &str) -> Result<(), AppError> {
        self.driver_clear_table_in(namespace, table).await
    }

    async fn drop_table_in(&self, namespace: Option<&str>, table: &str) -> Result<(), AppError> {
        self.driver_drop_table_in(namespace, table).await
    }
}

#[path = "redis_ops.rs"]
mod redis_ops;
use self::redis_ops::*;
