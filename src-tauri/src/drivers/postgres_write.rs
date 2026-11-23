use super::*;

impl PostgresDriver {
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_insert_row(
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
        let casts = self.load_write_types(&schema, table_clean).await?;
        validate_write_values(
            values
                .iter()
                .map(|(column, value)| (column.as_str(), value)),
            &casts,
        )?;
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
            placeholders.push(write_param(
                idx + 1,
                col_types.get(col).map_or("", String::as_str),
                casts.get(col),
            ));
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
                query = bind_write_value(query, val, col_type, casts.get(col));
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
        let (schema, table_clean) = self.resolve_table_in(&input.table, input.namespace.as_deref());
        let columns = self.describe_exact_table(&schema, table_clean).await?;
        let casts = self.load_write_types(&schema, table_clean).await?;
        validate_write_values(
            input
                .values
                .iter()
                .map(|(column, value)| (column.as_str(), value)),
            &casts,
        )?;
        validate_write_columns(pk_pairs.iter().map(|(column, _)| *column), &casts)?;
        validate_identity_values(
            pk_pairs.iter().map(|(column, value)| (*column, *value)),
            &casts,
        )?;
        crate::drivers::row_identity::validate_primary_key_rows(
            &input.table,
            &columns,
            [pk_pairs.iter().map(|(col, _)| *col)],
        )?;
        let values = &input.values;

        if values.is_empty() {
            return Err(AppError::new("update_row requires at least one value"));
        }

        let table_quoted = format!(
            "\"{}\".\"{}\"",
            schema.replace('"', "\"\""),
            table_clean.replace('"', "\"\"")
        );

        let col_types: HashMap<String, String> = columns
            .into_iter()
            .map(|col| (col.name, col.data_type.to_lowercase()))
            .collect();
        let mut set_clauses = Vec::new();
        let mut param_index = 1;
        for col in values.keys() {
            let placeholder = update_param(
                param_index,
                col,
                col_types.get(col).map_or("", String::as_str),
                casts.get(col),
            );
            set_clauses.push(format!(
                "\"{}\" = {}",
                col.replace('"', "\"\""),
                placeholder
            ));
            param_index += 1;
        }
        let set_list = set_clauses.join(", ");

        let mut where_clauses = Vec::with_capacity(pk_pairs.len());
        for (pk_col, _) in &pk_pairs {
            let pk_column_quoted = format!("\"{}\"", pk_col.replace('"', "\"\""));
            let pk_placeholder = write_param(
                param_index,
                col_types.get(*pk_col).map_or("", String::as_str),
                casts.get(*pk_col),
            );
            where_clauses.push(format!("{pk_column_quoted} = {pk_placeholder}"));
            param_index += 1;
        }

        let sql = format!(
            "UPDATE {} SET {} WHERE {}",
            table_quoted,
            set_list,
            where_clauses.join(" AND ")
        );

        let mut query = sqlx::query(&sql);
        for col in values.keys() {
            if let Some(val) = values.get(col) {
                let col_type = col_types.get(col).map(|s| s.as_str());
                query = bind_write_value(query, val, col_type, casts.get(col));
            }
        }
        for (pk_col, pk_val) in &pk_pairs {
            let pk_type_opt = col_types.get(*pk_col).map(|s| s.as_str());
            query = bind_write_value(query, pk_val, pk_type_opt, casts.get(*pk_col));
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
    pub(super) async fn driver_delete_row(
        &self,
        input: crate::model::DeleteRowInput,
    ) -> Result<QueryResult, AppError> {
        let pk_pairs = input.pk_pairs()?;
        let (schema, table_clean) = self.resolve_table_in(&input.table, input.namespace.as_deref());
        let columns = self.describe_exact_table(&schema, table_clean).await?;
        let casts = self.load_write_types(&schema, table_clean).await?;
        validate_write_columns(pk_pairs.iter().map(|(column, _)| *column), &casts)?;
        validate_identity_values(
            pk_pairs.iter().map(|(column, value)| (*column, *value)),
            &casts,
        )?;
        crate::drivers::row_identity::validate_primary_key_rows(
            &input.table,
            &columns,
            [pk_pairs.iter().map(|(col, _)| *col)],
        )?;

        let table_quoted = format!(
            "\"{}\".\"{}\"",
            schema.replace('"', "\"\""),
            table_clean.replace('"', "\"\"")
        );

        let col_types: HashMap<String, String> = columns
            .into_iter()
            .map(|col| (col.name, col.data_type.to_lowercase()))
            .collect();
        let mut where_clauses = Vec::with_capacity(pk_pairs.len());
        for (idx, (pk_col, _)) in pk_pairs.iter().enumerate() {
            let pk_column_quoted = format!("\"{}\"", pk_col.replace('"', "\"\""));
            let pk_placeholder = write_param(
                idx + 1,
                col_types.get(*pk_col).map_or("", String::as_str),
                casts.get(*pk_col),
            );
            where_clauses.push(format!("{pk_column_quoted} = {pk_placeholder}"));
        }
        let sql = format!(
            "DELETE FROM {} WHERE {}",
            table_quoted,
            where_clauses.join(" AND ")
        );

        let mut query = sqlx::query(&sql);
        for (pk_col, pk_val) in &pk_pairs {
            let pk_type_opt = col_types.get(*pk_col).map(|s| s.as_str());
            query = bind_write_value(query, pk_val, pk_type_opt, casts.get(*pk_col));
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
    pub(super) async fn driver_apply_batch_edits(
        &self,
        input: BatchEditInput,
    ) -> Result<QueryResult, AppError> {
        let (schema, table_clean) =
            self.resolve_batch_table(&input.table, input.namespace.as_deref());
        let columns = self.describe_exact_table(&schema, table_clean).await?;
        let casts = self.load_write_types(&schema, table_clean).await?;
        for update in &input.updates {
            validate_write_values(
                update
                    .values
                    .iter()
                    .map(|(column, value)| (column.as_str(), value)),
                &casts,
            )?;
            validate_write_values(
                update
                    .expected
                    .iter()
                    .map(|(column, value)| (column.as_str(), value)),
                &casts,
            )?;
            validate_write_columns(update.pk_pairs()?.iter().map(|(column, _)| *column), &casts)?;
            validate_identity_values(
                update
                    .expected
                    .iter()
                    .map(|(column, value)| (column.as_str(), value)),
                &casts,
            )?;
            validate_identity_values(update.pk_pairs()?.into_iter(), &casts)?;
        }
        for insert in &input.inserts {
            validate_write_values(
                insert
                    .values
                    .iter()
                    .map(|(column, value)| (column.as_str(), value)),
                &casts,
            )?;
        }
        for delete in &input.deletes {
            validate_write_columns(delete.pk_pairs()?.iter().map(|(column, _)| *column), &casts)?;
            validate_identity_values(delete.pk_pairs()?.into_iter(), &casts)?;
        }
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
                &columns,
                key_rows,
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
            let pk_pairs = upd.pk_pairs()?;
            let sql = build_batch_update_sql(&table_quoted, &upd, &col_types, &casts);

            let mut query = sqlx::query(&sql);
            for col in upd.values.keys() {
                if let Some(val) = upd.values.get(col) {
                    let col_type = col_types.get(col).map(|s| s.as_str());
                    query = bind_write_value(query, val, col_type, casts.get(col));
                }
            }
            for (pk_col, pk_val) in &pk_pairs {
                let pk_type_opt = col_types.get(*pk_col).map(|s| s.as_str());
                query = bind_write_value(query, pk_val, pk_type_opt, casts.get(*pk_col));
            }
            for (col, val) in &upd.expected {
                let col_type = col_types.get(col).map(|s| s.as_str());
                query = bind_write_value(query, val, col_type, casts.get(col));
            }

            let r = query.execute(&mut *tx).await?;
            if !upd.expected.is_empty() && r.rows_affected() != 1 {
                // Dropping `tx` rolls the whole batch back.
                return Err(AppError::new(format!(
                    "Row {} changed since the preview; no changes were applied.",
                    upd.pk_display()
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
                placeholders.push(write_param(
                    idx + 1,
                    col_types.get(col).map_or("", String::as_str),
                    casts.get(col),
                ));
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
                    query = bind_write_value(query, val, col_type, casts.get(col));
                }
            }

            let r = query.execute(&mut *tx).await?;
            total_affected += r.rows_affected();
        }

        for del in input.deletes {
            let pk_pairs = del.pk_pairs()?;
            let mut where_clauses = Vec::with_capacity(pk_pairs.len());
            for (idx, (pk_col, _)) in pk_pairs.iter().enumerate() {
                let pk_column_quoted = format!("\"{}\"", pk_col.replace('"', "\"\""));
                let pk_placeholder = write_param(
                    idx + 1,
                    col_types.get(*pk_col).map_or("", String::as_str),
                    casts.get(*pk_col),
                );
                where_clauses.push(format!("{pk_column_quoted} = {pk_placeholder}"));
            }
            let sql = format!(
                "DELETE FROM {} WHERE {}",
                table_quoted,
                where_clauses.join(" AND ")
            );

            let mut query = sqlx::query(&sql);
            for (pk_col, pk_val) in &pk_pairs {
                let pk_type_opt = col_types.get(*pk_col).map(|s| s.as_str());
                query = bind_write_value(query, pk_val, pk_type_opt, casts.get(*pk_col));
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
        let casts = self.load_write_types(&schema, table_clean).await?;
        for row in &rows {
            validate_write_values(
                columns
                    .iter()
                    .zip(row)
                    .map(|(column, value)| (column.as_str(), value)),
                &casts,
            )?;
        }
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
                    row_placeholders.push(write_param(
                        param_idx,
                        col_types.get(col).map_or("", String::as_str),
                        casts.get(col),
                    ));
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
                    let cast = col_name.and_then(|c| casts.get(c));
                    query = bind_write_value(query, val, col_type, cast);
                }
            }
            query.execute(&mut *tx).await?;
        }

        tx.commit().await?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_generate_logical_dump(&self) -> Result<String, AppError> {
        self.generate_logical_dump_in(None).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_generate_logical_dump_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<String, AppError> {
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_backup_to_path(
        &self,
        output_path: &std::path::Path,
    ) -> Result<(), AppError> {
        self.backup_to_path_in(None, output_path).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_backup_to_path_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
    ) -> Result<(), AppError> {
        let cancellation = crate::backup_cancellation::BackupCancellation::default();
        self.backup_to_path_cancellable_in(namespace, output_path, &cancellation)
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
            tokio::io::BufWriter::with_capacity(1 << 20, file),
            cancellation,
        );
        postgres_backup::generate_dump_to_writer_with_options(
            &self.pool,
            &schemas,
            &mut writer,
            Some(cancellation),
            on_progress,
        )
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

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_execute_script_stream_in(
        &self,
        namespace: Option<&str>,
        statements: crate::drivers::RestoreStatementRx,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<ScriptOutcome, AppError> {
        let schema = self.effective_schema(namespace);
        let outcome = postgres_backup::execute_script_stream(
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
