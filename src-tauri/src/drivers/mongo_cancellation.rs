use super::*;

fn cancellable_mongo_operation(sql: &str) -> Option<MqlOp> {
    use mongodb::bson::doc;
    let cleaned = crate::drivers::strip_leading_comments(sql).trim();
    if cleaned.starts_with("db.") {
        return parse_mql(cleaned).ok();
    }
    let parsed = parse_mongo_select(cleaned)?;
    let sort = parsed
        .sort_field
        .map(|field| doc! { field: if parsed.sort_asc { 1 } else { -1 } });
    Some(MqlOp::Find {
        collection: parsed.collection,
        filter: doc! {},
        projection: None,
        sort,
        limit: clamp_find_limit(i64::from(parsed.limit), DEFAULT_COLLECTION_PAGE_LIMIT),
        skip: u64::from(parsed.skip),
    })
}

async fn run_cancellable_mongo_operation(
    client: &mongodb::Client,
    database: &str,
    op: MqlOp,
    session: &mut mongodb::ClientSession,
) -> Result<QueryResult, AppError> {
    match op {
        MqlOp::Count { collection, filter } => {
            let coll: mongodb::Collection<Document> =
                client.database(database).collection(&collection);
            let count = coll.count_documents(filter).session(session).await?;
            Ok(QueryResult::single("count", json!(count), None))
        }
        MqlOp::Find {
            collection,
            filter,
            projection,
            sort,
            limit,
            skip,
        } => {
            let coll: mongodb::Collection<Document> =
                client.database(database).collection(&collection);
            let mut find = coll.find(filter).limit(limit).skip(skip);
            if let Some(projection) = projection {
                find = find.projection(projection);
            }
            if let Some(sort) = sort {
                find = find.sort(sort);
            }
            let mut cursor = find.session(&mut *session).await?;
            let mut docs = Vec::new();
            while let Some(doc) = cursor.next(&mut *session).await {
                docs.push(doc?);
            }
            Ok(docs_to_result(docs))
        }
        MqlOp::CreateCollection { collection } => {
            client
                .database(database)
                .create_collection(&collection)
                .session(session)
                .await?;
            Ok(QueryResult::single("created", json!(collection), Some(1)))
        }
        MqlOp::DropCollection { collection } => {
            client
                .database(database)
                .collection::<Document>(&collection)
                .drop()
                .session(session)
                .await?;
            Ok(QueryResult::single("dropped", json!(collection), Some(1)))
        }
        MqlOp::RenameCollection {
            collection,
            new_name,
        } => {
            client
                .database("admin")
                .run_command(rename_collection_command(database, &collection, &new_name))
                .session(session)
                .await?;
            Ok(QueryResult::single("renamed", json!(new_name), Some(1)))
        }
        MqlOp::Insert {
            collection,
            document,
        } => {
            let result = client
                .database(database)
                .collection::<Document>(&collection)
                .insert_one(document)
                .session(session)
                .await?;
            Ok(QueryResult::single(
                "inserted_id",
                json!(result.inserted_id.to_string()),
                Some(1),
            ))
        }
        MqlOp::InsertMany {
            collection,
            documents,
        } => {
            let result = client
                .database(database)
                .collection::<Document>(&collection)
                .insert_many(documents)
                .session(session)
                .await?;
            let count = result.inserted_ids.len() as u64;
            Ok(QueryResult::single(
                "inserted_count",
                json!(count),
                Some(count),
            ))
        }
        MqlOp::UpdateOne {
            collection,
            filter,
            update,
        } => {
            let result = client
                .database(database)
                .collection::<Document>(&collection)
                .update_one(filter, update)
                .session(session)
                .await?;
            Ok(QueryResult::single(
                "modified_count",
                json!(result.modified_count),
                Some(result.modified_count),
            ))
        }
        MqlOp::UpdateMany {
            collection,
            filter,
            update,
        } => {
            let result = client
                .database(database)
                .collection::<Document>(&collection)
                .update_many(filter, update)
                .session(session)
                .await?;
            Ok(QueryResult::single(
                "modified_count",
                json!(result.modified_count),
                Some(result.modified_count),
            ))
        }
        MqlOp::DeleteOne { collection, filter } => {
            let result = client
                .database(database)
                .collection::<Document>(&collection)
                .delete_one(filter)
                .session(session)
                .await?;
            Ok(QueryResult::single(
                "deleted_count",
                json!(result.deleted_count),
                Some(result.deleted_count),
            ))
        }
        MqlOp::DeleteMany { collection, filter } => {
            let result = client
                .database(database)
                .collection::<Document>(&collection)
                .delete_many(filter)
                .session(session)
                .await?;
            Ok(QueryResult::single(
                "deleted_count",
                json!(result.deleted_count),
                Some(result.deleted_count),
            ))
        }
        MqlOp::CreateIndex {
            collection,
            keys,
            name,
            unique,
        } => {
            let opts = mongodb::options::IndexOptions::builder()
                .name(name)
                .unique(Some(unique))
                .build();
            let model = mongodb::IndexModel::builder()
                .keys(keys)
                .options(opts)
                .build();
            let result = client
                .database(database)
                .collection::<Document>(&collection)
                .create_index(model)
                .session(session)
                .await?;
            Ok(QueryResult::single(
                "index_name",
                json!(result.index_name),
                Some(1),
            ))
        }
        MqlOp::DropIndex { collection, name } => {
            client
                .database(database)
                .collection::<Document>(&collection)
                .drop_index(&name)
                .session(session)
                .await?;
            Ok(QueryResult::single("dropped_index", json!(name), Some(1)))
        }
    }
}

impl MongoDriver {
    pub(super) fn can_cancel_query(&self, sql: &str) -> bool {
        self.cancellation_options.is_some() && cancellable_mongo_operation(sql).is_some()
    }

    pub(super) async fn execute_cancellable_query(
        &self,
        namespace: Option<&str>,
        sql: &str,
        mut cancel: tokio::sync::watch::Receiver<bool>,
        report_error: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<QueryResult, AppError> {
        use mongodb::bson::doc;

        let options = self
            .cancellation_options
            .clone()
            .ok_or_else(|| AppError::new("MongoDB query cancellation is unavailable"))?;
        let op = cancellable_mongo_operation(sql)
            .ok_or_else(|| AppError::new("MongoDB query cannot be cancelled"))?;
        if *cancel.borrow() {
            return Err(AppError::new("Query stopped before execution."));
        }
        // An isolated client prevents an uncertain late killSessions request from
        // affecting a session later reused by the application's main client.
        let client = mongodb::Client::with_options(options)?;
        let mut session = tokio::select! {
            result = client.start_session() => result?,
            _ = cancel.changed() => return Err(AppError::new("Query stopped before execution.")),
        };
        let id = session.id().clone();
        let db = self.resolve_db(namespace);
        let execution = run_cancellable_mongo_operation(&client, &db, op, &mut session);
        tokio::pin!(execution);
        let mut retry = false;
        let mut stop_requested = false;
        loop {
            tokio::select! {
                biased;
                result = &mut execution => return if stop_requested { result.map_err(|error| AppError::new(format!("Stop requested; changes may already have been applied. {error}"))) } else { result },
                _ = async {
                    if retry { tokio::time::sleep(std::time::Duration::from_millis(250)).await; }
                    else { let _ = cancel.changed().await; }
                } => {
                    stop_requested = true;
                    let kill = tokio::time::timeout(std::time::Duration::from_secs(5),
                        async { self.client.database("admin").run_command(doc! { "killSessions": [id.clone()] }).await }).await;
                    match kill {
                        Ok(Ok(_)) => retry = true,
                        Ok(Err(error)) => { retry = false; report_error(format!("Could not stop the query: {error}. It may still be running; you can retry.")); },
                        Err(_) => { retry = false; report_error("Could not stop the query: cancellation timed out. It may still be running; you can retry.".to_string()); },
                    }
                }
            }
        }
    }
}
