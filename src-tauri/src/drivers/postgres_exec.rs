use super::*;

impl PostgresDriver {
    pub(super) fn effective_schema(&self, namespace: Option<&str>) -> String {
        match namespace.map(str::trim).filter(|s| !s.is_empty()) {
            Some(ns) => ns.to_string(),
            None => self.schema.read().unwrap().clone(),
        }
    }

    pub(super) fn search_path_set_sql(schema: &str) -> Option<String> {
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
    pub(super) async fn run_statements_checked(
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
    pub(super) fn resolve_schema_and_table<'a>(&'a self, table: &'a str) -> (String, &'a str) {
        if let Some((s, t)) = table.split_once('.') {
            (s.trim_matches('"').to_string(), t.trim_matches('"'))
        } else {
            let schema = self.schema.read().unwrap().clone();
            (schema, table.trim_matches('"'))
        }
    }

    pub(super) fn resolve_table_in<'a>(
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

    pub(super) fn resolve_batch_table<'a>(
        &'a self,
        table: &'a str,
        namespace: Option<&str>,
    ) -> (String, &'a str) {
        self.resolve_table_in(table, namespace)
    }

    #[cfg(test)]
    pub(super) fn qualified_table_sql(&self, table: &str) -> String {
        self.qualified_table_sql_in(table, None)
    }

    pub(super) async fn describe_exact_table(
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
    pub(super) fn qualified_table_sql_in(&self, table: &str, namespace: Option<&str>) -> String {
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        format!(
            "{}.{}",
            postgres_backup::quote_ident(&schema),
            postgres_backup::quote_ident(table_clean)
        )
    }

    pub(super) async fn get_column_types_in(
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

pub(super) async fn run_statements(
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
            let mut column_types: Vec<sqlx::postgres::PgTypeInfo> = Vec::new();
            let mut money_cols: Vec<(usize, sqlx::postgres::PgTypeInfo)> = Vec::new();
            let mut pending_money: Vec<Vec<Option<Vec<u8>>>> = Vec::new();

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
                    column_types = row
                        .columns()
                        .iter()
                        .map(|column| column.type_info().clone())
                        .collect();
                    money_cols = row
                        .columns()
                        .iter()
                        .enumerate()
                        .filter(|(_, c)| postgres_money_value::contains_money(c.type_info()))
                        .map(|(i, c)| (i, c.type_info().clone()))
                        .collect();
                }
                let cells: Vec<Value> = col_decoders
                    .iter()
                    .enumerate()
                    .map(|(i, dec)| {
                        if money_cols.iter().any(|(index, _)| *index == i) {
                            Value::Null
                        } else {
                            decode_pg_cell(&row, i, *dec)
                        }
                    })
                    .collect();
                if !money_cols.is_empty() {
                    pending_money.push(
                        money_cols
                            .iter()
                            .map(|(i, _)| postgres_typed_value::capture(&row, *i))
                            .collect::<Result<_, _>>()?,
                    );
                }
                rows.push(cells);
                if rows.len() >= row_cap {
                    break;
                }
            }
            drop(stream);
            postgres_money_value::reject_opaque_money(&mut *conn, &column_types).await?;
            if !money_cols.is_empty() {
                let scale = money_scale(&mut *conn).await?;
                for (row, raw_values) in rows.iter_mut().zip(pending_money) {
                    for ((i, ty), bytes) in money_cols.iter().zip(raw_values) {
                        row[*i] = postgres_typed_value::decode(bytes.as_deref(), ty, scale)?;
                    }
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

pub(super) async fn run_cancellable_statements(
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
