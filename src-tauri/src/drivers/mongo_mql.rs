use super::mongo_backup::{format_view_creation, read_backup_catalog_entry};
use super::*;

impl MongoDriver {
    pub(crate) async fn write_logical_dump_to_writer<W: tokio::io::AsyncWrite + Send + Unpin>(
        &self,
        namespace: Option<&str>,
        writer: &mut W,
    ) -> Result<(), AppError> {
        use futures_util::TryStreamExt;
        use tokio::io::AsyncWriteExt;

        let header = format!(
            "// EasyDatabase MongoDB Logical Backup\n// Date: {}\n\n",
            chrono::Utc::now()
        );
        writer
            .write_all(header.as_bytes())
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let current_db_name = self.resolve_db(namespace);
        let target_dbs = if current_db_name.is_empty() || current_db_name == "*" {
            let dbs = self.list_databases().await?;
            if dbs.is_empty() {
                vec!["test".to_string()]
            } else {
                dbs
            }
        } else {
            vec![current_db_name]
        };

        for db_name in &target_dbs {
            let db_header = format!(
                "// -----------------------------------------------------\n\
                 // Database: {}\n\
                 // -----------------------------------------------------\n\n",
                db_name
            );
            writer
                .write_all(db_header.as_bytes())
                .await
                .map_err(|e| AppError::new(e.to_string()))?;
            let db = self.client.database(db_name);
            // Server-added options for ordinary collections must not prevent dumping their data.
            let mut collections = db.list_collections().await?.with_type::<Document>();
            let mut views = Vec::new();

            while let Some(spec) = collections.try_next().await? {
                let (coll, view_options) = read_backup_catalog_entry(&spec)?;
                // system.js stores user-defined functions and accepts ordinary inserts.
                if coll.starts_with("system.") && coll != "system.js" {
                    continue;
                }
                if let Some(options) = view_options {
                    views.push(format_view_creation(coll, options.clone()));
                    continue;
                }
                let coll_header = format!("// Collection: {}.{}\n", db_name, coll);
                writer
                    .write_all(coll_header.as_bytes())
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;

                let collection: mongodb::Collection<Document> = db.collection(coll);

                let mut cursor = collection
                    .find(mongodb::bson::doc! {})
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;

                let mut chunk_buf = String::new();
                let mut docs_in_chunk = 0;

                while let Some(doc) = cursor
                    .try_next()
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?
                {
                    chunk_buf.push_str(&format_mongo_dump_insert(coll, &doc));
                    docs_in_chunk += 1;

                    if docs_in_chunk >= 200 {
                        writer
                            .write_all(chunk_buf.as_bytes())
                            .await
                            .map_err(|e| AppError::new(e.to_string()))?;
                        chunk_buf.clear();
                        docs_in_chunk = 0;
                    }
                }

                if !chunk_buf.is_empty() {
                    writer
                        .write_all(chunk_buf.as_bytes())
                        .await
                        .map_err(|e| AppError::new(e.to_string()))?;
                }

                writer
                    .write_all(b"\n")
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
            }
            for statement in views {
                writer
                    .write_all(statement.as_bytes())
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
            }
        }

        writer
            .flush()
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    /// Execute a console MQL query (`db.<collection>.find/countDocuments/...`).
    pub(super) async fn run_mql(&self, db: &str, input: &str) -> Result<QueryResult, AppError> {
        use futures_util::StreamExt;

        let cleaned = crate::drivers::strip_leading_comments(input).trim();
        if cleaned.is_empty() {
            return Ok(QueryResult::default());
        }

        match parse_mql(cleaned)? {
            MqlOp::CreateCollection { collection } => {
                self.client
                    .database(db)
                    .create_collection(&collection)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single("created", json!(collection), Some(1)))
            }
            MqlOp::DropCollection { collection } => {
                self.client
                    .database(db)
                    .collection::<Document>(&collection)
                    .drop()
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single("dropped", json!(collection), Some(1)))
            }
            MqlOp::RenameCollection {
                collection,
                new_name,
            } => {
                self.client
                    .database("admin")
                    .run_command(rename_collection_command(db, &collection, &new_name))
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single("renamed", json!(new_name), Some(1)))
            }
            MqlOp::Count { collection, filter } => {
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                let count = coll
                    .count_documents(filter)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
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
                    self.client.database(db).collection(&collection);
                let mut find = coll.find(filter).limit(limit).skip(skip);
                if let Some(p) = projection {
                    find = find.projection(p);
                }
                if let Some(s) = sort {
                    find = find.sort(s);
                }
                let mut cursor = find.await.map_err(|e| AppError::new(e.to_string()))?;
                let mut all_docs: Vec<Document> = Vec::new();
                while let Some(doc) = cursor.next().await {
                    all_docs.push(doc.map_err(|e| AppError::new(e.to_string()))?);
                }
                Ok(docs_to_result(all_docs))
            }
            MqlOp::Insert {
                collection,
                document,
            } => {
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                let res = coll
                    .insert_one(document)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single(
                    "inserted_id",
                    json!(res.inserted_id.to_string()),
                    Some(1),
                ))
            }
            MqlOp::InsertMany {
                collection,
                documents,
            } => {
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                let res = coll
                    .insert_many(documents)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                let count = res.inserted_ids.len() as u64;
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
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                let res = coll
                    .update_one(filter, update)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single(
                    "modified_count",
                    json!(res.modified_count),
                    Some(res.modified_count),
                ))
            }
            MqlOp::UpdateMany {
                collection,
                filter,
                update,
            } => {
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                let res = coll
                    .update_many(filter, update)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single(
                    "modified_count",
                    json!(res.modified_count),
                    Some(res.modified_count),
                ))
            }
            MqlOp::DeleteOne { collection, filter } => {
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                let res = coll
                    .delete_one(filter)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single(
                    "deleted_count",
                    json!(res.deleted_count),
                    Some(res.deleted_count),
                ))
            }
            MqlOp::DeleteMany { collection, filter } => {
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                let res = coll
                    .delete_many(filter)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single(
                    "deleted_count",
                    json!(res.deleted_count),
                    Some(res.deleted_count),
                ))
            }
            MqlOp::CreateIndex {
                collection,
                keys,
                name,
                unique,
            } => {
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                let opts = mongodb::options::IndexOptions::builder()
                    .name(name)
                    .unique(Some(unique))
                    .build();
                let model = mongodb::IndexModel::builder()
                    .keys(keys)
                    .options(opts)
                    .build();
                let res = coll
                    .create_index(model)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single(
                    "index_name",
                    json!(res.index_name),
                    Some(1),
                ))
            }
            MqlOp::DropIndex { collection, name } => {
                let coll: mongodb::Collection<Document> =
                    self.client.database(db).collection(&collection);
                coll.drop_index(&name)
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;
                Ok(QueryResult::single("dropped_index", json!(name), Some(1)))
            }
        }
    }
}
