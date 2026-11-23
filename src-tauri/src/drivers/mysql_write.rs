use super::*;

impl MysqlDriver {
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_insert_row(
        &self,
        input: crate::model::InsertRowInput,
    ) -> Result<QueryResult, AppError> {
        let values = &input.values;

        if values.is_empty() {
            return Err(AppError::new("insert_row requires at least one value"));
        }

        let table_quoted = self.qualified_table_in(&input.table, input.namespace.as_deref());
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_update_row(
        &self,
        input: crate::model::UpdateRowInput,
    ) -> Result<QueryResult, AppError> {
        let pk_pairs = input.pk_pairs()?;
        let (db, table_clean) = self.resolve_table_in(&input.table, input.namespace.as_deref());
        let mut conn = self.pool.acquire().await?;
        crate::drivers::row_identity::validate_primary_key_rows(
            &input.table,
            &describe_table_on_connection_in(&mut conn, db.as_deref(), table_clean).await?,
            [pk_pairs.iter().map(|(col, _)| *col)],
        )?;
        let values = &input.values;

        if values.is_empty() {
            return Err(AppError::new("update_row requires at least one value"));
        }

        let table_quoted = self.qualified_table_in(&input.table, input.namespace.as_deref());
        let set_clauses: Vec<String> = values
            .keys()
            .map(|col| format!("`{}` = ?", col.replace('`', "``")))
            .collect();
        let set_list = set_clauses.join(", ");
        let where_clauses: Vec<String> = pk_pairs
            .iter()
            .map(|(col, _)| format!("`{}` = ?", col.replace('`', "``")))
            .collect();

        let sql = format!(
            "UPDATE {} SET {} WHERE {}",
            table_quoted,
            set_list,
            where_clauses.join(" AND ")
        );

        let mut query = sqlx::query(&sql);
        for col in values.keys() {
            if let Some(val) = values.get(col) {
                query = bind_mysql_value(query, val);
            }
        }
        for (_, pk_val) in &pk_pairs {
            query = bind_mysql_value(query, pk_val);
        }

        let result = query.execute(&mut *conn).await?;

        Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(result.rows_affected()),
            execution_log: None,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_delete_row(
        &self,
        input: crate::model::DeleteRowInput,
    ) -> Result<QueryResult, AppError> {
        let pk_pairs = input.pk_pairs()?;
        let (db, table_clean) = self.resolve_table_in(&input.table, input.namespace.as_deref());
        let mut conn = self.pool.acquire().await?;
        crate::drivers::row_identity::validate_primary_key_rows(
            &input.table,
            &describe_table_on_connection_in(&mut conn, db.as_deref(), table_clean).await?,
            [pk_pairs.iter().map(|(col, _)| *col)],
        )?;

        let table_quoted = self.qualified_table_in(&input.table, input.namespace.as_deref());
        let where_clauses: Vec<String> = pk_pairs
            .iter()
            .map(|(col, _)| format!("`{}` = ?", col.replace('`', "``")))
            .collect();
        let sql = format!(
            "DELETE FROM {} WHERE {}",
            table_quoted,
            where_clauses.join(" AND ")
        );

        let mut query = sqlx::query(&sql);
        for (_, pk_val) in &pk_pairs {
            query = bind_mysql_value(query, pk_val);
        }

        let result = query.execute(&mut *conn).await?;

        Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(result.rows_affected()),
            execution_log: None,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_apply_batch_edits(
        &self,
        input: BatchEditInput,
    ) -> Result<QueryResult, AppError> {
        let (db, table_clean) = self.resolve_table_in(&input.table, input.namespace.as_deref());
        let mut tx = self.pool.begin().await?;
        if !input.updates.is_empty() || !input.deletes.is_empty() {
            let mut key_rows = Vec::with_capacity(input.updates.len() + input.deletes.len());
            for upd in &input.updates {
                key_rows.push(
                    upd.pk_pairs()?
                        .into_iter()
                        .map(|(col, _)| col)
                        .collect::<Vec<_>>(),
                );
            }
            for del in &input.deletes {
                key_rows.push(
                    del.pk_pairs()?
                        .into_iter()
                        .map(|(col, _)| col)
                        .collect::<Vec<_>>(),
                );
            }
            crate::drivers::row_identity::validate_primary_key_rows(
                &input.table,
                &describe_table_on_connection_in(&mut tx, db.as_deref(), table_clean).await?,
                key_rows,
            )?;
        }
        let mut total_affected = 0;

        let table_quoted = self.qualified_table_in(&input.table, input.namespace.as_deref());

        for upd in input.updates {
            if upd.values.is_empty() {
                continue;
            }
            let pk_pairs = upd.pk_pairs()?;
            let set_clauses: Vec<String> = upd
                .values
                .keys()
                .map(|col| format!("`{}` = ?", col.replace('`', "``")))
                .collect();
            let set_list = set_clauses.join(", ");
            let where_clauses: Vec<String> = pk_pairs
                .iter()
                .map(|(col, _)| format!("`{}` = ?", col.replace('`', "``")))
                .collect();
            let expected_cols: Vec<&str> = upd.expected.keys().map(String::as_str).collect();
            let where_sql = format!(
                "{}{}",
                where_clauses.join(" AND "),
                expected_predicates(&expected_cols)
            );
            let sql = format!(
                "UPDATE {} SET {} WHERE {}",
                table_quoted, set_list, where_sql
            );
            let mut query = sqlx::query(&sql);
            for col in upd.values.keys() {
                if let Some(val) = upd.values.get(col) {
                    query = bind_mysql_value(query, val);
                }
            }
            for (_, pk_val) in &pk_pairs {
                query = bind_mysql_value(query, pk_val);
            }
            for val in upd.expected.values() {
                query = bind_mysql_value(query, val);
            }
            let r = query.execute(&mut *tx).await?;
            if !upd.expected.is_empty() && r.rows_affected() != 1 {
                // MySQL returns rows_affected == 0 when SET values equal existing column values.
                // Verify whether the row still exists with its expected values before failing.
                let check_sql =
                    format!("SELECT 1 FROM {} WHERE {} LIMIT 1", table_quoted, where_sql);
                let mut check_query = sqlx::query(&check_sql);
                for (_, pk_val) in &pk_pairs {
                    check_query = bind_mysql_value(check_query, pk_val);
                }
                for val in upd.expected.values() {
                    check_query = bind_mysql_value(check_query, val);
                }
                if check_query.fetch_optional(&mut *tx).await?.is_none() {
                    // Dropping `tx` rolls the whole batch back.
                    return Err(AppError::new(format!(
                        "Row {} changed since the preview; no changes were applied.",
                        upd.pk_display()
                    )));
                }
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
            let pk_pairs = del.pk_pairs()?;
            let where_clauses: Vec<String> = pk_pairs
                .iter()
                .map(|(col, _)| format!("`{}` = ?", col.replace('`', "``")))
                .collect();
            let sql = format!(
                "DELETE FROM {} WHERE {}",
                table_quoted,
                where_clauses.join(" AND ")
            );
            let mut query = sqlx::query(&sql);
            for (_, pk_val) in &pk_pairs {
                query = bind_mysql_value(query, pk_val);
            }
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_bulk_insert(
        &self,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        self.bulk_insert_in(None, table, columns, rows).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_bulk_insert_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        if rows.is_empty() || columns.is_empty() {
            return Ok(());
        }

        let table_quoted = self.qualified_table_in(table, namespace);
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_generate_logical_dump_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<String, AppError> {
        let mut buf = Vec::new();
        self.write_logical_dump_to_writer_in(namespace, &mut buf)
            .await?;
        String::from_utf8(buf).map_err(|e| AppError::new(e.to_string()))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_backup_to_path(
        &self,
        output_path: &std::path::Path,
    ) -> Result<(), AppError> {
        let cancellation = crate::backup_cancellation::BackupCancellation::default();
        self.backup_to_path_cancellable_in(None, output_path, &cancellation)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_backup_to_path_cancellable_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
    ) -> Result<(), AppError> {
        self.driver_backup_to_path_cancellable_with_progress_in(
            namespace,
            output_path,
            cancellation,
            &|_| {},
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_backup_to_path_cancellable_with_progress_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
        on_progress: &(dyn Fn(crate::drivers::BackupProgress) + Send + Sync),
    ) -> Result<(), AppError> {
        let file = tokio::fs::File::create(output_path)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        let mut writer = crate::backup_cancellation::CancellableWriter::new(
            tokio::io::BufWriter::with_capacity(1 << 20, file),
            cancellation,
        );
        self.write_logical_dump_to_writer_with_progress_in(namespace, &mut writer, on_progress)
            .await?;
        tokio::io::AsyncWriteExt::flush(&mut writer)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_execute_script(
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
        if let Some(db) = self.effective_database(None) {
            select_schema_on_connection(&mut conn, &db).await?;
        }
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_execute_script_in(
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
        if let Some(database) = self.effective_database(namespace) {
            select_schema_on_connection(&mut conn, &database).await?;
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_execute_script_stream_in(
        &self,
        namespace: Option<&str>,
        mut statements: crate::drivers::RestoreStatementRx,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<ScriptOutcome, AppError> {
        let mut outcome = ScriptOutcome::default();
        if crate::restore_cancellation::cancelled(cancellation) {
            return Ok(outcome.cancelled());
        }
        let mut conn = self.script_connection().await?;
        if let Some(database) = self.effective_database(namespace) {
            select_schema_on_connection(&mut conn, &database).await?;
        }
        let mut count = 0usize;
        while let Some(stmt) = statements.recv().await {
            if crate::restore_cancellation::cancelled(cancellation) {
                return Ok(outcome.cancelled());
            }
            count += 1;
            if let Err(error) = sqlx::query(&stmt.sql).execute(&mut conn).await {
                let message = format!("Error at statement {count}: {error}");
                if !continue_on_error {
                    return Err(AppError::new(message));
                }
                outcome = outcome.with_error(message);
            }
            on_progress(count, stmt.bytes_read);
        }
        if !crate::restore_cancellation::begin_finish(cancellation) {
            return Ok(outcome.cancelled());
        }
        Ok(outcome)
    }
}
