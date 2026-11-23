use super::*;

impl MongoDriver {
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_insert_document(
        &self,
        input: InsertDocumentInput,
    ) -> Result<QueryResult, AppError> {
        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(input.namespace.as_deref()))
            .collection(&input.collection);

        let doc = json_map_to_doc(&input.document)?;

        let result = collection
            .insert_one(doc)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        Ok(QueryResult::single(
            "inserted_id",
            serde_json::json!(result.inserted_id.to_string()),
            Some(1),
        ))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_update_documents(
        &self,
        input: UpdateDocumentInput,
    ) -> Result<QueryResult, AppError> {
        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(input.namespace.as_deref()))
            .collection(&input.collection);

        let filter = json_map_to_doc(&input.filter)?;
        let update = json_map_to_doc(&input.update)?;

        let result = collection
            .update_many(filter, update)
            .upsert(input.upsert.unwrap_or(false))
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        Ok(QueryResult {
            columns: vec![
                "matched_count".to_string(),
                "modified_count".to_string(),
                "upserted_count".to_string(),
            ],
            rows: vec![vec![
                serde_json::json!(result.matched_count),
                serde_json::json!(result.modified_count),
                serde_json::json!(result.upserted_id.as_ref().map(|_| 1u64).unwrap_or(0)),
            ]],
            rows_affected: Some(result.modified_count),
            execution_log: None,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_delete_documents(
        &self,
        input: DeleteDocumentInput,
    ) -> Result<QueryResult, AppError> {
        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(input.namespace.as_deref()))
            .collection(&input.collection);

        let filter = json_map_to_doc(&input.filter)?;

        let result = collection
            .delete_many(filter)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        Ok(QueryResult::single(
            "deleted_count",
            serde_json::json!(result.deleted_count),
            Some(result.deleted_count),
        ))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_replace_document(
        &self,
        input: ReplaceDocumentInput,
    ) -> Result<QueryResult, AppError> {
        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(input.namespace.as_deref()))
            .collection(&input.collection);

        let filter = json_map_to_doc(&input.filter)?;
        let mut replacement = json_map_to_doc(&input.replacement)?;
        let upsert = input.upsert.unwrap_or(false);
        strip_matching_id_for_replace(&filter, &mut replacement, upsert);

        let result = collection
            .replace_one(filter, replacement)
            .upsert(upsert)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        Ok(QueryResult {
            columns: vec![
                "matched_count".to_string(),
                "modified_count".to_string(),
                "upserted_count".to_string(),
            ],
            rows: vec![vec![
                serde_json::json!(result.matched_count),
                serde_json::json!(result.modified_count),
                serde_json::json!(result.upserted_id.as_ref().map(|_| 1u64).unwrap_or(0)),
            ]],
            rows_affected: Some(result.modified_count),
            execution_log: None,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_query_collection(
        &self,
        collection: &str,
        filter_json: &str,
        project_json: Option<&str>,
        sort_json: Option<&str>,
        sort_field: Option<&str>,
        sort_asc: bool,
        limit: i64,
        skip: u64,
    ) -> Result<QueryResult, AppError> {
        self.query_collection_in(
            None,
            collection,
            filter_json,
            project_json,
            sort_json,
            sort_field,
            sort_asc,
            limit,
            skip,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_query_collection_in(
        &self,
        namespace: Option<&str>,
        collection: &str,
        filter_json: &str,
        project_json: Option<&str>,
        sort_json: Option<&str>,
        sort_field: Option<&str>,
        sort_asc: bool,
        limit: i64,
        skip: u64,
    ) -> Result<QueryResult, AppError> {
        use futures_util::StreamExt;
        use mongodb::bson::Document;

        let db = self.resolve_db(namespace);
        let coll: mongodb::Collection<Document> = self.client.database(&db).collection(collection);

        let filter = parse_json_doc(filter_json)?;

        let mut find_options = coll.find(filter);
        let safe_limit = clamp_find_limit(limit, DEFAULT_COLLECTION_PAGE_LIMIT);
        find_options = find_options.limit(safe_limit).skip(skip);

        if let Some(proj_str) = project_json {
            let proj_trimmed = proj_str.trim();
            if !proj_trimmed.is_empty() && proj_trimmed != "{}" {
                let projection = parse_json_doc(proj_trimmed)?;
                find_options = find_options.projection(projection);
            }
        }

        let mut sorted = false;
        if let Some(sort_str) = sort_json {
            let sort_trimmed = sort_str.trim();
            if !sort_trimmed.is_empty() && sort_trimmed != "{}" {
                let sort_doc = parse_json_doc(sort_trimmed)?;
                find_options = find_options.sort(sort_doc);
                sorted = true;
            }
        }

        if !sorted {
            if let Some(field) = sort_field {
                if !field.is_empty() {
                    let direction = if sort_asc { 1i32 } else { -1i32 };
                    find_options = find_options.sort(mongodb::bson::doc! { field: direction });
                }
            }
        }

        let mut cursor = find_options
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let mut all_docs: Vec<Document> = Vec::new();
        while let Some(doc) = cursor.next().await {
            all_docs.push(doc.map_err(|e| AppError::new(e.to_string()))?);
        }

        Ok(docs_to_result(all_docs))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_count_documents(
        &self,
        table: &str,
        filter_json: &str,
    ) -> Result<u64, AppError> {
        self.count_documents_in(None, table, filter_json).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_count_documents_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        filter_json: &str,
    ) -> Result<u64, AppError> {
        let db = self.resolve_db(namespace);
        let coll: mongodb::Collection<Document> = self.client.database(&db).collection(table);
        let filter = parse_json_doc(filter_json)?;
        coll.count_documents(filter)
            .await
            .map_err(|e| AppError::new(e.to_string()))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_aggregate(
        &self,
        collection: &str,
        pipeline_json: &str,
    ) -> Result<QueryResult, AppError> {
        self.aggregate_in(None, collection, pipeline_json).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_aggregate_in(
        &self,
        namespace: Option<&str>,
        collection: &str,
        pipeline_json: &str,
    ) -> Result<QueryResult, AppError> {
        use futures_util::StreamExt;
        use mongodb::bson::Document;

        let db = self.resolve_db(namespace);
        let coll: mongodb::Collection<Document> = self.client.database(&db).collection(collection);
        let pipeline = parse_json_docs_array(pipeline_json)?;
        let mut cursor = coll
            .aggregate(pipeline)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let mut all_docs: Vec<Document> = Vec::new();
        while let Some(doc) = cursor.next().await {
            all_docs.push(doc.map_err(|e| AppError::new(e.to_string()))?);
        }

        Ok(docs_to_result(all_docs))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_insert_row(
        &self,
        input: crate::model::InsertRowInput,
    ) -> Result<QueryResult, AppError> {
        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(input.namespace.as_deref()))
            .collection(&input.table);

        let doc = json_map_to_doc(&input.values)?;

        let result = collection
            .insert_one(doc)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        Ok(QueryResult::single(
            "inserted_id",
            serde_json::json!(result.inserted_id.to_string()),
            Some(1),
        ))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_update_row(
        &self,
        input: crate::model::UpdateRowInput,
    ) -> Result<QueryResult, AppError> {
        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(input.namespace.as_deref()))
            .collection(&input.table);

        let filter = crate::drivers::mongo_batch::build_mongo_update_filter(&input)?;
        let update = crate::drivers::mongo_batch::build_mongo_update_doc(&input)?;

        let result = collection
            .update_one(filter, update)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        if !input.expected.is_empty() && result.matched_count != 1 {
            return Err(AppError::new(format!(
                "Row {}={} changed since the preview (expected 1 row, matched {}).",
                input.pk_column, input.pk_value, result.matched_count
            )));
        }

        Ok(QueryResult {
            columns: vec!["matched_count".to_string(), "modified_count".to_string()],
            rows: vec![vec![
                serde_json::json!(result.matched_count),
                serde_json::json!(result.modified_count),
            ]],
            rows_affected: Some(if input.expected.is_empty() {
                result.modified_count
            } else {
                result.matched_count
            }),
            execution_log: None,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_delete_row(
        &self,
        input: crate::model::DeleteRowInput,
    ) -> Result<QueryResult, AppError> {
        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(input.namespace.as_deref()))
            .collection(&input.table);

        let filter = crate::drivers::mongo_batch::build_mongo_delete_filter(&input)?;

        let result = collection
            .delete_one(filter)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        Ok(QueryResult::single(
            "deleted_count",
            serde_json::json!(result.deleted_count),
            Some(result.deleted_count),
        ))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_apply_batch_edits(
        &self,
        input: BatchEditInput,
    ) -> Result<QueryResult, AppError> {
        let db_name = self.resolve_db(input.namespace.as_deref());
        let table = input.table.clone();
        crate::drivers::mongo_batch::execute_mongo_batch_edits(
            &self.client,
            &db_name,
            &table,
            input,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_fetch_rows_by_pk(
        &self,
        table: &str,
        pk_column: &str,
        pk_values: &[serde_json::Value],
    ) -> Result<QueryResult, AppError> {
        self.fetch_rows_by_pk_in(None, table, pk_column, pk_values)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_fetch_rows_by_pk_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        pk_column: &str,
        pk_values: &[serde_json::Value],
    ) -> Result<QueryResult, AppError> {
        use futures_util::StreamExt;
        if pk_values.is_empty() {
            return Ok(QueryResult {
                columns: vec![pk_column.to_string()],
                rows: vec![],
                rows_affected: None,
                execution_log: None,
            });
        }

        let db_name = self.resolve_db(namespace);
        let collection: mongodb::Collection<Document> =
            self.client.database(&db_name).collection(table);

        let mut bson_pks = Vec::with_capacity(pk_values.len());
        for v in pk_values {
            let b = try_json_to_bson(v)?;
            bson_pks.push(coerce_pk_bson(pk_column, b));
        }

        let filter = mongodb::bson::doc! {
            pk_column: { "$in": bson_pks }
        };

        let mut cursor = collection
            .find(filter)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let mut docs = Vec::new();
        while let Some(doc) = cursor.next().await {
            docs.push(doc.map_err(|e| AppError::new(e.to_string()))?);
        }

        let mut res = docs_to_result(docs);
        if !res.columns.iter().any(|c| c == pk_column) {
            res.columns.insert(0, pk_column.to_string());
            for row in &mut res.rows {
                row.insert(0, serde_json::Value::Null);
            }
        }
        if let Ok(schema_cols) = self.describe_table_in(namespace, table).await {
            for col in schema_cols {
                if !res.columns.iter().any(|c| c == &col.name) {
                    res.columns.push(col.name);
                    for row in &mut res.rows {
                        row.push(serde_json::Value::Null);
                    }
                }
            }
        }
        Ok(res)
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

        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(namespace))
            .collection(table);

        let mut docs = Vec::new();
        for row in rows {
            let mut doc = Document::new();
            for (i, col) in columns.iter().enumerate() {
                if i < row.len() {
                    let bson_val = import_cell_to_bson(&row[i])?;
                    let coerced = if col == "_id" {
                        coerce_pk_bson(col, bson_val)
                    } else {
                        bson_val
                    };
                    doc.insert(col, coerced);
                }
            }
            docs.push(doc);
        }

        collection
            .insert_many(docs)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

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
        let mut buf = Vec::new();
        self.write_logical_dump_to_writer(namespace, &mut buf)
            .await?;
        String::from_utf8(buf).map_err(|e| AppError::new(e.to_string()))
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
        let file = tokio::fs::File::create(output_path)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        let mut writer = crate::backup_cancellation::CancellableWriter::new(
            tokio::io::BufWriter::with_capacity(1 << 20, file),
            cancellation,
        );
        self.write_logical_dump_to_writer_with_progress(namespace, &mut writer, on_progress)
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
        let total = statements.len();
        if total == 0 {
            let outcome = ScriptOutcome::default();
            return Ok(if crate::restore_cancellation::begin_finish(cancellation) {
                outcome
            } else {
                outcome.cancelled()
            });
        }

        let db_name = self.resolve_db(namespace);
        let db = self.client.database(&db_name);
        let mut outcome = ScriptOutcome::default();
        let replacements = super::mongo_backup::legacy_view_replacements(statements)?;
        let last_statement = statements
            .iter()
            .enumerate()
            .rev()
            .find_map(|(i, statement)| {
                let statement = replacements.get(&i).unwrap_or(statement);
                (!crate::drivers::strip_leading_comments(statement)
                    .trim()
                    .is_empty())
                .then_some(i)
            });

        let mut current_coll: Option<String> = None;
        let mut pending_docs: Vec<Document> = Vec::new();
        let mut pending_indices: Vec<usize> = Vec::new();

        for (i, stmt) in statements.iter().enumerate() {
            if crate::restore_cancellation::cancelled(cancellation) {
                return Ok(outcome.cancelled());
            }
            let stmt = replacements.get(&i).unwrap_or(stmt);
            let trimmed = crate::drivers::strip_leading_comments(stmt).trim();
            if trimmed.is_empty() {
                if pending_docs.is_empty() {
                    on_progress(i + 1);
                } else {
                    pending_indices.push(i);
                }
                continue;
            }

            if let Some((coll, json_str)) = parse_mongo_insert_statement(trimmed) {
                if current_coll.as_deref() != Some(coll.as_str()) || pending_docs.len() >= 1000 {
                    if let Some(ref c) = current_coll {
                        if !pending_docs.is_empty() {
                            let collection: mongodb::Collection<Document> = db.collection(c);
                            let docs = std::mem::take(&mut pending_docs);
                            match collection.insert_many(docs).await {
                                Ok(_) => {}
                                Err(e) => {
                                    let msg = format!("Batch insert error in {c}: {e}");
                                    if !continue_on_error {
                                        return Err(AppError::new(msg));
                                    }
                                    outcome = outcome.with_error(msg);
                                }
                            }
                            for idx in pending_indices.drain(..) {
                                on_progress(idx + 1);
                            }
                        }
                    }
                    current_coll = Some(coll);
                }

                match parse_json_docs_array(&json_str) {
                    Ok(docs) => {
                        if docs.is_empty() {
                            on_progress(i + 1);
                        } else {
                            pending_docs.extend(docs);
                            pending_indices.push(i);
                        }
                    }
                    Err(e) => {
                        let msg = format!("Error at statement {}/{}: {}", i + 1, total, e);
                        if !continue_on_error {
                            return Err(AppError::new(msg));
                        }
                        outcome = outcome.with_error(msg);
                        on_progress(i + 1);
                    }
                }
            } else {
                // Not an insert statement: flush any pending batch first
                if let Some(ref c) = current_coll {
                    if !pending_docs.is_empty() {
                        let collection: mongodb::Collection<Document> = db.collection(c);
                        let docs = std::mem::take(&mut pending_docs);
                        match collection.insert_many(docs).await {
                            Ok(_) => {}
                            Err(e) => {
                                let msg = format!("Batch insert error in {c}: {e}");
                                if !continue_on_error {
                                    return Err(AppError::new(msg));
                                }
                                outcome = outcome.with_error(msg);
                            }
                        }
                        for idx in pending_indices.drain(..) {
                            on_progress(idx + 1);
                        }
                    }
                }
                current_coll = None;

                // Run MQL
                if crate::restore_cancellation::cancelled(cancellation) {
                    return Ok(outcome.cancelled());
                }
                if Some(i) == last_statement
                    && !crate::restore_cancellation::begin_finish(cancellation)
                {
                    return Ok(outcome.cancelled());
                }
                if let Err(e) = self.run_restore_statement(&db, trimmed).await {
                    let msg = format!("Error at statement {}/{}: {}", i + 1, total, e);
                    if !continue_on_error {
                        return Err(AppError::new(msg));
                    }
                    outcome = outcome.with_error(msg);
                }
                on_progress(i + 1);
            }
        }

        // Flush remainder
        if crate::restore_cancellation::cancelled(cancellation) {
            return Ok(outcome.cancelled());
        }
        if let Some(ref c) = current_coll {
            if !pending_docs.is_empty() {
                if !crate::restore_cancellation::begin_finish(cancellation) {
                    return Ok(outcome.cancelled());
                }
                let collection: mongodb::Collection<Document> = db.collection(c);
                let docs = std::mem::take(&mut pending_docs);
                match collection.insert_many(docs).await {
                    Ok(_) => {}
                    Err(e) => {
                        let msg = format!("Batch insert error in {c}: {e}");
                        if !continue_on_error {
                            return Err(AppError::new(msg));
                        }
                        outcome = outcome.with_error(msg);
                    }
                }
                for idx in pending_indices.drain(..) {
                    on_progress(idx + 1);
                }
            }
        }

        if !crate::restore_cancellation::begin_finish(cancellation) {
            return Ok(outcome.cancelled());
        }
        Ok(outcome)
    }
}
