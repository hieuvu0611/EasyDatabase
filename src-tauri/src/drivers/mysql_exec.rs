use super::*;

pub(crate) async fn select_schema_on_connection(
    conn: &mut sqlx::MySqlConnection,
    database: &str,
) -> Result<(), AppError> {
    let sql = format!("USE {}", quote_ident(database));
    conn.execute(sql.as_str()).await?;
    Ok(())
}

impl MysqlDriver {
    pub(crate) fn set_active_database(&self, db: &str) {
        if let Ok(mut guard) = self.active_database.write() {
            let trimmed = db.trim();
            *guard = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
    }

    #[must_use]
    pub(crate) fn effective_database(&self, namespace: Option<&str>) -> Option<String> {
        if let Some(ns) = namespace.map(str::trim).filter(|s| !s.is_empty()) {
            return Some(ns.to_string());
        }
        if let Ok(guard) = self.active_database.read() {
            if let Some(db) = guard.as_deref().filter(|s| !s.is_empty()) {
                return Some(db.to_string());
            }
        }
        self.pool
            .connect_options()
            .get_database()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    }

    #[must_use]
    pub(crate) fn resolve_table_in<'a>(
        &self,
        table: &'a str,
        namespace: Option<&str>,
    ) -> (Option<String>, &'a str) {
        let trimmed = table.trim();
        if let Some(ns) = namespace.map(str::trim).filter(|s| !s.is_empty()) {
            let quoted_prefix = format!("{}.", quote_ident(ns));
            if let Some(rest) = trimmed.strip_prefix(&quoted_prefix) {
                let unquoted = rest
                    .strip_prefix('`')
                    .and_then(|s| s.strip_suffix('`'))
                    .unwrap_or(rest);
                return (Some(ns.to_string()), unquoted);
            }
            let unquoted = trimmed
                .strip_prefix('`')
                .and_then(|s| s.strip_suffix('`'))
                .unwrap_or(trimmed);
            return (Some(ns.to_string()), unquoted);
        }
        if let Some((db, t)) = trimmed.split_once('.') {
            let db_clean = db.trim().trim_matches('`');
            let t_clean = t.trim().trim_matches('`');
            if !db_clean.is_empty() {
                return (Some(db_clean.to_string()), t_clean);
            }
        }
        let t_clean = trimmed
            .strip_prefix('`')
            .and_then(|s| s.strip_suffix('`'))
            .unwrap_or(trimmed);
        (self.effective_database(None), t_clean)
    }

    #[must_use]
    pub(crate) fn qualified_table_in(&self, table: &str, namespace: Option<&str>) -> String {
        let (db, table_clean) = self.resolve_table_in(table, namespace);
        match db {
            Some(db_name) => format!(
                "{}.{}",
                quote_ident(&db_name),
                quote_ident(&table_clean.replace("``", "`"))
            ),
            None => quote_ident(&table_clean.replace("``", "`")),
        }
    }

    pub(super) async fn script_connection(&self) -> Result<sqlx::MySqlConnection, AppError> {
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

    pub(super) fn schema_script_database(
        &self,
        namespace: Option<&str>,
    ) -> Result<String, AppError> {
        self.effective_database(namespace)
            .ok_or_else(|| AppError::new("A specific database is required for schema changes"))
    }

    /// Shared body of `run_query_in` / `run_read_only_query_in`. In read-only mode the
    /// statements run inside a read-only transaction that is always rolled back.
    pub(super) async fn run_statements_checked_in(
        &self,
        namespace: Option<&str>,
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
        if let Some(db) = self.effective_database(namespace) {
            select_schema_on_connection(&mut conn, &db).await?;
        }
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
    pub(crate) async fn write_logical_dump_to_writer_in<W: tokio::io::AsyncWrite + Send + Unpin>(
        &self,
        namespace: Option<&str>,
        writer: &mut W,
    ) -> Result<(), AppError> {
        self.write_logical_dump_to_writer_with_progress_in(namespace, writer, &|_| {})
            .await
    }

    pub(crate) async fn write_logical_dump_to_writer_with_progress_in<
        W: tokio::io::AsyncWrite + Send + Unpin,
    >(
        &self,
        namespace: Option<&str>,
        writer: &mut W,
        on_progress: &(dyn Fn(crate::drivers::BackupProgress) + Send + Sync),
    ) -> Result<(), AppError> {
        use tokio::io::AsyncWriteExt;

        const MYSQL_DUMP_CHUNK_MAX_BYTES: usize = 1 << 20;

        let header = format!(
            "-- EasyDatabase MySQL Logical Backup\n-- Date: {}\n\n",
            chrono::Utc::now()
        );
        writer
            .write_all(header.as_bytes())
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let tables = self.list_tables_in(namespace).await?;
        let table_count = tables.len();
        let mut total_rows = 0u64;
        let mut conn = self.pool.acquire().await?.detach();
        if let Some(db) = self.effective_database(namespace) {
            select_schema_on_connection(&mut conn, &db).await?;
        }
        let _ = sqlx::query("SET SESSION max_execution_time = 0")
            .execute(&mut conn)
            .await;

        for (table_index, table_info) in tables.iter().enumerate() {
            let table = &table_info.name;
            on_progress(crate::drivers::BackupProgress {
                table_index,
                table_count,
                table: table.clone(),
                rows: total_rows,
            });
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
                let columns = self.describe_table_in(namespace, table).await?;
                let pk_cols: Vec<String> = columns
                    .iter()
                    .filter(|col| col.is_pk)
                    .map(|col| format!("`{}`", col.name.replace('`', "``")))
                    .collect();
                let mut col_defs = Vec::new();
                for col in &columns {
                    let nullable_str = if col.nullable { "" } else { " NOT NULL" };
                    let pk_str = if col.is_pk && pk_cols.len() == 1 {
                        " PRIMARY KEY"
                    } else {
                        ""
                    };
                    col_defs.push(format!(
                        "    `{}` {}{}{}",
                        col.name.replace('`', "``"),
                        col.data_type,
                        nullable_str,
                        pk_str
                    ));
                }
                if pk_cols.len() > 1 {
                    col_defs.push(format!("    PRIMARY KEY ({})", pk_cols.join(", ")));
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
                    total_rows += 1;

                    if rows_in_chunk >= 200 || chunk_buf.len() >= MYSQL_DUMP_CHUNK_MAX_BYTES {
                        writer
                            .write_all(chunk_buf.as_bytes())
                            .await
                            .map_err(|e| AppError::new(e.to_string()))?;
                        chunk_buf.clear();
                        rows_in_chunk = 0;
                        on_progress(crate::drivers::BackupProgress {
                            table_index,
                            table_count,
                            table: table.clone(),
                            rows: total_rows,
                        });
                    }
                }
                drop(stream);

                if !chunk_buf.is_empty() {
                    writer
                        .write_all(chunk_buf.as_bytes())
                        .await
                        .map_err(|e| AppError::new(e.to_string()))?;
                    on_progress(crate::drivers::BackupProgress {
                        table_index,
                        table_count,
                        table: table.clone(),
                        rows: total_rows,
                    });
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

pub(crate) async fn run_statements(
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
