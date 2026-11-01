#![allow(clippy::unwrap_used)]
use super::*;

impl RedisDriver {
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_count_rows_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<u64, AppError> {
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_set_database(&self, db: &str) -> Result<(), AppError> {
        let db_idx: u32 = db
            .parse()
            .map_err(|e| AppError::new(format!("Invalid database index: {e}")))?;
        *self.db_index.write().unwrap() = db_idx;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_run_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_query_in(None, sql).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_run_query_in(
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_run_read_only_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        self.run_query_in(namespace, sql).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_fetch_table_for_compare(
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_execute_script(
        &self,
        statements: &[String],
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize) + Send + Sync),
    ) -> Result<ScriptOutcome, AppError> {
        self.execute_script_in(None, statements, continue_on_error, on_progress, None)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_execute_script_in(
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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn driver_is_read_only_query(&self, query: &str) -> bool {
        crate::drivers::is_read_only_redis_command(query)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn driver_split_script_statements(&self, script: &str) -> Vec<String> {
        script
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#') && !line.starts_with("--"))
            .map(ToString::to_string)
            .collect()
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_clear_table_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<(), AppError> {
        let mut conn = self.get_connection(namespace).await?;
        let _: () = ::redis::cmd("DEL")
            .arg(table)
            .query_async(&mut *conn)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_drop_table_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<(), AppError> {
        self.clear_table_in(namespace, table).await
    }
}

pub(super) fn parse_redis_command(sql: &str) -> Vec<String> {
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

pub(super) fn format_redis_value(val: ::redis::Value) -> QueryResult {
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
