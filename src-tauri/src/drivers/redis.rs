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
        let mut conn = self.get_connection(namespace).await?;
        let trimmed = table.trim();
        if trimmed.is_empty() {
            let size: u64 = ::redis::cmd("DBSIZE")
                .query_async(&mut *conn)
                .await
                .map_err(|e| AppError::new(e.to_string()))?;
            return Ok(size);
        }

        let key_type: String = ::redis::cmd("TYPE")
            .arg(trimmed)
            .query_async(&mut *conn)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let count: u64 = match key_type.as_str() {
            "string" => 1,
            "hash" => ::redis::cmd("HLEN")
                .arg(trimmed)
                .query_async(&mut *conn)
                .await
                .map_err(|e| AppError::new(e.to_string()))?,
            "list" => ::redis::cmd("LLEN")
                .arg(trimmed)
                .query_async(&mut *conn)
                .await
                .map_err(|e| AppError::new(e.to_string()))?,
            "set" => ::redis::cmd("SCARD")
                .arg(trimmed)
                .query_async(&mut *conn)
                .await
                .map_err(|e| AppError::new(e.to_string()))?,
            "zset" => ::redis::cmd("ZCARD")
                .arg(trimmed)
                .query_async(&mut *conn)
                .await
                .map_err(|e| AppError::new(e.to_string()))?,
            _ => 0,
        };
        Ok(count)
    }

    #[allow(clippy::unwrap_used)]
    async fn set_database(&self, db: &str) -> Result<(), AppError> {
        let db_idx: u32 = db
            .parse()
            .map_err(|e| AppError::new(format!("Invalid database index: {e}")))?;
        *self.db_index.write().unwrap() = db_idx;
        Ok(())
    }

    async fn run_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_query_in(None, sql).await
    }

    #[allow(clippy::unwrap_used)]
    async fn run_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        let args = parse_redis_command(sql);
        if args.is_empty() {
            return Err(AppError::new("Empty command"));
        }

        let mut conn = self.get_connection(namespace).await?;
        let mut cmd = ::redis::cmd(&args[0]);
        for arg in &args[1..] {
            cmd.arg(arg);
        }

        let renames_client = args[0].eq_ignore_ascii_case("CLIENT")
            && args
                .get(1)
                .is_some_and(|arg| arg.eq_ignore_ascii_case("SETNAME"));
        let previous_identity = if renames_client {
            let mut identity = self
                .cancellation_identity
                .write()
                .map_err(|_| AppError::new("Redis cancellation identity lock is poisoned"))?;
            Some(std::mem::replace(
                &mut *identity,
                Err("Redis client name may have changed; reconnect to enable Stop".into()),
            ))
        } else {
            None
        };
        let res_val: ::redis::Value = cmd
            .query_async(&mut *conn)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        if let (Some(Ok((id, run_id, _))), ::redis::Value::Okay, Some(name)) =
            (previous_identity, &res_val, args.get(2))
        {
            *self
                .cancellation_identity
                .write()
                .map_err(|_| AppError::new("Redis cancellation identity lock is poisoned"))? =
                Ok((id, run_id, name.clone()));
        }

        if args[0].eq_ignore_ascii_case("SELECT") {
            if let Some(Ok(db_idx)) = args.get(1).map(|s| s.parse::<u32>()) {
                self.current_conn_db.store(db_idx, Ordering::Relaxed);
                if namespace.map(str::trim).filter(|s| !s.is_empty()).is_none() {
                    *self.db_index.write().unwrap() = db_idx;
                }
            }
        }

        Ok(format_redis_value(res_val))
    }

    async fn run_read_only_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_query_in(namespace, sql).await
    }

    async fn fetch_table_for_compare(
        &self,
        table: &str,
        _pk_cols: &[String],
        limit: usize,
    ) -> Result<QueryResult, AppError> {
        let mut conn = self.get_connection(None).await?;
        let key_type: String = ::redis::cmd("TYPE")
            .arg(table)
            .query_async(&mut *conn)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let stop_idx = isize::try_from(limit.saturating_sub(1)).unwrap_or(49_999);

        match key_type.as_str() {
            "none" => Ok(QueryResult::default()),
            "string" => {
                let val: String = ::redis::cmd("GET")
                    .arg(table)
                    .query_async(&mut *conn)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult {
                    columns: vec!["Key".to_string(), "Value".to_string()],
                    rows: vec![vec![serde_json::json!(table), serde_json::json!(val)]],
                    rows_affected: None,
                    execution_log: None,
                })
            }
            "hash" => {
                let mut pairs: Vec<(String, String)> = ::redis::cmd("HGETALL")
                    .arg(table)
                    .query_async(&mut *conn)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                pairs.sort_by(|a, b| a.0.cmp(&b.0));
                let rows = pairs
                    .into_iter()
                    .take(limit)
                    .map(|(f, v)| vec![serde_json::json!(f), serde_json::json!(v)])
                    .collect();
                Ok(QueryResult {
                    columns: vec!["Field".to_string(), "Value".to_string()],
                    rows,
                    rows_affected: None,
                    execution_log: None,
                })
            }
            "list" => {
                let items: Vec<String> = ::redis::cmd("LRANGE")
                    .arg(table)
                    .arg(0)
                    .arg(stop_idx)
                    .query_async(&mut *conn)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                let rows = items
                    .into_iter()
                    .enumerate()
                    .map(|(idx, v)| vec![serde_json::json!(idx), serde_json::json!(v)])
                    .collect();
                Ok(QueryResult {
                    columns: vec!["Index".to_string(), "Value".to_string()],
                    rows,
                    rows_affected: None,
                    execution_log: None,
                })
            }
            "set" => {
                let mut members: Vec<String> = ::redis::cmd("SMEMBERS")
                    .arg(table)
                    .query_async(&mut *conn)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                members.sort();
                let rows = members
                    .into_iter()
                    .take(limit)
                    .map(|m| vec![serde_json::json!(m)])
                    .collect();
                Ok(QueryResult {
                    columns: vec!["Member".to_string()],
                    rows,
                    rows_affected: None,
                    execution_log: None,
                })
            }
            "zset" => {
                let pairs: Vec<(String, String)> = ::redis::cmd("ZRANGE")
                    .arg(table)
                    .arg(0)
                    .arg(stop_idx)
                    .arg("WITHSCORES")
                    .query_async(&mut *conn)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                let rows = pairs
                    .into_iter()
                    .map(|(m, s)| vec![serde_json::json!(m), serde_json::json!(s)])
                    .collect();
                Ok(QueryResult {
                    columns: vec!["Member".to_string(), "Score".to_string()],
                    rows,
                    rows_affected: None,
                    execution_log: None,
                })
            }
            _ => Ok(QueryResult::default()),
        }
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
        let total = statements.len();
        let mut outcome = ScriptOutcome::default();
        let last_command = statements.iter().rposition(|stmt| {
            let trimmed = stmt.trim();
            !trimmed.is_empty() && !trimmed.starts_with('#') && !trimmed.starts_with("--")
        });
        for (i, stmt) in statements.iter().enumerate() {
            if crate::restore_cancellation::cancelled(cancellation) {
                return Ok(outcome.cancelled());
            }
            let trimmed = stmt.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("--") {
                on_progress(i + 1);
                continue;
            }
            if Some(i) == last_command && !crate::restore_cancellation::begin_finish(cancellation) {
                return Ok(outcome.cancelled());
            }
            if let Err(e) = self.run_query_in(namespace, trimmed).await {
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

fn parse_redis_command(sql: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut quote_char = ' ';
    let mut escaped = false;
    let mut had_token = false;

    for c in sql.chars() {
        if in_quotes {
            if escaped {
                match c {
                    'n' => current.push('\n'),
                    'r' => current.push('\r'),
                    't' => current.push('\t'),
                    other => current.push(other),
                }
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == quote_char {
                in_quotes = false;
            } else {
                current.push(c);
            }
        } else if c == '\'' || c == '"' {
            in_quotes = true;
            quote_char = c;
            had_token = true;
        } else if c.is_whitespace() {
            if had_token {
                args.push(std::mem::take(&mut current));
                had_token = false;
            }
        } else {
            current.push(c);
            had_token = true;
        }
    }
    if had_token {
        args.push(current);
    }
    args
}

fn format_redis_value(val: ::redis::Value) -> QueryResult {
    match val {
        ::redis::Value::Nil => QueryResult::single("Result", serde_json::json!("nil"), None),
        ::redis::Value::Int(i) => QueryResult::single("Value", serde_json::json!(i), None),
        ::redis::Value::Data(bytes) => {
            let s = String::from_utf8_lossy(&bytes).into_owned();
            QueryResult::single("Value", serde_json::json!(s), None)
        }
        ::redis::Value::Status(s) => QueryResult::single("Status", serde_json::json!(s), None),
        ::redis::Value::Okay => QueryResult::single("Status", serde_json::json!("OK"), None),
        ::redis::Value::Bulk(arr) => {
            let mut rows = Vec::new();
            let mut columns = Vec::new();

            if arr.len() % 2 == 0 && arr.iter().all(|x| matches!(x, ::redis::Value::Data(_))) {
                columns.push("Field".to_string());
                columns.push("Value".to_string());
                for i in (0..arr.len()).step_by(2) {
                    let f = match &arr[i] {
                        ::redis::Value::Data(b) => String::from_utf8_lossy(b).into_owned(),
                        _ => "".to_string(),
                    };
                    let v = match &arr[i + 1] {
                        ::redis::Value::Data(b) => String::from_utf8_lossy(b).into_owned(),
                        _ => "".to_string(),
                    };
                    rows.push(vec![serde_json::json!(f), serde_json::json!(v)]);
                }
            } else {
                columns.push("Index".to_string());
                columns.push("Value".to_string());
                for (idx, item) in arr.into_iter().enumerate() {
                    let val_str = match item {
                        ::redis::Value::Nil => "nil".to_string(),
                        ::redis::Value::Int(i) => i.to_string(),
                        ::redis::Value::Data(b) => String::from_utf8_lossy(&b).into_owned(),
                        ::redis::Value::Status(s) => s,
                        ::redis::Value::Okay => "OK".to_string(),
                        _ => format!("{:?}", item),
                    };
                    rows.push(vec![serde_json::json!(idx), serde_json::json!(val_str)]);
                }
            }
            QueryResult {
                columns,
                rows,
                rows_affected: None,
                execution_log: None,
            }
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn formats_hash_pairs_as_field_value_rows() {
        let val = ::redis::Value::Bulk(vec![
            ::redis::Value::Data(b"name".to_vec()),
            ::redis::Value::Data(b"ada".to_vec()),
        ]);
        let res = format_redis_value(val);
        assert_eq!(res.columns, vec!["Field", "Value"]);
        assert_eq!(res.rows, vec![vec![json!("name"), json!("ada")]]);
    }

    #[test]
    fn formats_scalar_as_single_cell() {
        let res = format_redis_value(::redis::Value::Int(5));
        assert_eq!(res.columns, vec!["Value"]);
        assert_eq!(res.rows, vec![vec![json!(5)]]);
    }

    #[test]
    fn parse_db_index_supports_explicit_interleaved_indices_and_fallback() {
        assert_eq!(parse_db_index(None, 2).unwrap(), 2);
        assert_eq!(parse_db_index(Some(""), 2).unwrap(), 2);
        assert_eq!(parse_db_index(Some("  "), 2).unwrap(), 2);
        assert_eq!(parse_db_index(Some("0"), 2).unwrap(), 0);
        assert_eq!(parse_db_index(Some("7"), 2).unwrap(), 7);
        assert_eq!(parse_db_index(Some("db3"), 2).unwrap(), 3);
        assert_eq!(parse_db_index(Some("DB15"), 2).unwrap(), 15);
        assert!(parse_db_index(Some("invalid"), 0).is_err());
    }

    /// Disposable Redis whose logical DB 15 may be flushed by the test.
    async fn live_driver() -> RedisDriver {
        let url = std::env::var("TOOLSQL_TEST_REDIS_URL").expect("TOOLSQL_TEST_REDIS_URL");
        let client = ::redis::Client::open(url).expect("client");
        let manager = RedisConnection::connect(&client).await.expect("connect");
        RedisDriver::new(client, manager).await
    }

    async fn seed(driver: &RedisDriver, db: &str, count: usize) {
        driver
            .run_query_in(Some(db), "FLUSHDB")
            .await
            .expect("flush");
        let mut conn = driver.get_connection(Some(db)).await.expect("conn");
        for chunk in (0..count).collect::<Vec<_>>().chunks(500) {
            let mut cmd = ::redis::cmd("MSET");
            for i in chunk {
                cmd.arg(format!("k{i}")).arg("v");
            }
            let _: () = cmd.query_async(&mut *conn).await.expect("mset");
        }
    }

    #[tokio::test]
    #[ignore = "requires a disposable Redis in TOOLSQL_TEST_REDIS_URL (DB 15 is flushed)"]
    async fn listing_reports_truncation_and_compare_refuses_partial_keyspace() {
        let driver = live_driver().await;

        seed(&driver, "15", EXPLORER_KEY_LIMIT).await;
        let exact = driver
            .list_table_listing_in(Some("15"))
            .await
            .expect("listing");
        assert_eq!(exact.tables.len(), EXPLORER_KEY_LIMIT);
        assert!(
            !exact.truncated,
            "a keyspace of exactly the limit is complete"
        );

        seed(&driver, "15", EXPLORER_KEY_LIMIT + 500).await;
        let capped = driver
            .list_table_listing_in(Some("15"))
            .await
            .expect("listing");
        assert_eq!(capped.tables.len(), EXPLORER_KEY_LIMIT);
        assert!(capped.truncated);
        let schema = driver
            .describe_schema_in(Some("15"))
            .await
            .expect("compare under limit");
        assert_eq!(
            schema.len(),
            EXPLORER_KEY_LIMIT + 500,
            "compare reads every key"
        );

        seed(&driver, "15", COMPARE_KEY_LIMIT + 1).await;
        let err = match driver.describe_schema_in(Some("15")).await {
            Ok(_) => panic!("compare must refuse a keyspace over the limit"),
            Err(e) => e,
        };
        assert!(err.0.contains("more than"), "{}", err.0);

        driver
            .run_query_in(Some("15"), "FLUSHDB")
            .await
            .expect("cleanup");
    }
}
