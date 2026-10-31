use std::sync::{Arc, RwLock};

use async_trait::async_trait;
use mongodb::bson::Document;
use serde_json::json;

use crate::drivers::export_stream::{ChunkSender, RecordBatcher};
use crate::drivers::{Driver, ScriptOutcome};
use crate::error::AppError;
use crate::model::{
    BatchEditInput, CatalogEntry, CatalogKind, ColumnInfo, DeleteDocumentInput, IndexInfo,
    InsertDocumentInput, QueryResult, RefactorPreview, ReplaceDocumentInput, SchemaInfo, TableInfo,
    TableSchemaInfo, UpdateDocumentInput,
};

use super::catalog::CATALOG_ENTRY_LIMIT;
use super::mongo_utils::*;

#[path = "mongo_cancellation.rs"]
mod cancellation;

#[cfg(test)]
#[path = "mongo_cancellation_tests.rs"]
mod cancellation_tests;

pub struct MongoDriver {
    client: mongodb::Client,
    db: RwLock<String>,
    cancellation_options: Option<mongodb::options::ClientOptions>,
}

impl MongoDriver {
    #[cfg(test)]
    pub fn new(client: mongodb::Client, db: String) -> Self {
        Self {
            client,
            db: RwLock::new(db),
            cancellation_options: None,
        }
    }
    pub(crate) fn with_cancellation_options(
        client: mongodb::Client,
        db: String,
        options: mongodb::options::ClientOptions,
    ) -> Self {
        Self {
            client,
            db: RwLock::new(db),
            cancellation_options: Some(options),
        }
    }
    #[allow(clippy::unwrap_used)]
    fn current_db(&self) -> String {
        self.db.read().unwrap().clone()
    }

    fn resolve_db(&self, namespace: Option<&str>) -> String {
        match namespace.map(str::trim).filter(|s| !s.is_empty()) {
            Some(ns) => ns.to_string(),
            None => self.current_db(),
        }
    }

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
            let coll_names = db
                .list_collection_names()
                .await
                .map_err(|e| AppError::new(e.to_string()))?;

            for coll in coll_names {
                let coll_header = format!("// Collection: {}.{}\n", db_name, coll);
                writer
                    .write_all(coll_header.as_bytes())
                    .await
                    .map_err(|e| AppError::new(e.to_string()))?;

                let collection: mongodb::Collection<Document> = db.collection(&coll);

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
                    let json = serde_json::to_string(&doc).unwrap_or_default();
                    chunk_buf.push_str(&format!("db.{}.insert({});\n", coll, json));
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
        }

        writer
            .flush()
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    /// Execute a console MQL query (`db.<collection>.find/countDocuments/...`).
    async fn run_mql(&self, db: &str, input: &str) -> Result<QueryResult, AppError> {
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

#[async_trait]
impl Driver for MongoDriver {
    fn supports_query_cancellation(&self, sql: &str, _read_only: bool) -> bool {
        self.can_cancel_query(sql)
    }

    async fn run_cancellable_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
        _read_only: bool,
        cancel: tokio::sync::watch::Receiver<bool>,
        report_error: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<QueryResult, AppError> {
        self.execute_cancellable_query(namespace, sql, cancel, report_error)
            .await
    }

    fn supports_mcp_write_approval(&self) -> bool {
        true
    }
    fn current_namespace(&self) -> Option<String> {
        Some(self.current_db())
    }

    async fn ping(&self) -> Result<(), AppError> {
        use mongodb::bson::doc;

        // `ping` needs no privileges and returns immediately; listing databases
        // requires `listDatabases` and scans catalog metadata.
        self.client
            .database("admin")
            .run_command(doc! { "ping": 1 })
            .await
            .map(|_| ())
            .map_err(|e| AppError::new(format!("MongoDB ping failed: {e}")))
    }

    #[allow(clippy::unwrap_used)]
    async fn set_database(&self, db: &str) -> Result<(), AppError> {
        *self.db.write().unwrap() = db.to_string();
        Ok(())
    }

    async fn list_databases(&self) -> Result<Vec<String>, AppError> {
        let system = ["admin", "config", "local"];
        let mut names = self
            .client
            .list_database_names()
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        names.retain(|n| !system.contains(&n.as_str()));
        names.sort();
        Ok(names)
    }

    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
        self.list_schemas_in(None).await
    }

    async fn list_schemas_in(&self, namespace: Option<&str>) -> Result<Vec<SchemaInfo>, AppError> {
        // MongoDB: schemas don't exist. Return current database as the single "schema".
        Ok(vec![SchemaInfo {
            name: self.resolve_db(namespace),
        }])
    }

    async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
        self.list_tables_in(None).await
    }

    async fn list_tables_in(&self, namespace: Option<&str>) -> Result<Vec<TableInfo>, AppError> {
        let database = self.client.database(&self.resolve_db(namespace));
        let names = database
            .list_collection_names()
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        let mut sorted = names;
        sorted.sort();
        Ok(sorted.into_iter().map(|name| TableInfo { name }).collect())
    }

    async fn list_catalog(&self) -> Result<Vec<CatalogEntry>, AppError> {
        // Reads each database directly — never touches `current_db`.
        let mut entries = Vec::new();
        for db in self.list_databases().await? {
            let mut names = self
                .client
                .database(&db)
                .list_collection_names()
                .await
                .map_err(|e| {
                    AppError::new(format!("failed to list collections in \"{db}\": {e}"))
                })?;
            names.sort();
            entries.extend(names.into_iter().map(|name| CatalogEntry {
                namespace: Some(db.clone()),
                name,
                kind: CatalogKind::Collection,
                columns: Vec::new(),
            }));
            if entries.len() >= CATALOG_ENTRY_LIMIT {
                entries.truncate(CATALOG_ENTRY_LIMIT);
                break;
            }
        }
        Ok(entries)
    }

    async fn describe_table(&self, table: &str) -> Result<Vec<ColumnInfo>, AppError> {
        self.describe_table_in(None, table).await
    }

    async fn describe_table_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ColumnInfo>, AppError> {
        // Sample up to 10 documents to discover field names
        use mongodb::bson::Document;
        let collection: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(namespace))
            .collection(table);

        let mut cursor = collection
            .find(mongodb::bson::doc! {})
            .limit(10)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let mut field_set: std::collections::LinkedList<String> =
            std::collections::LinkedList::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        if seen.insert("_id".to_string()) {
            field_set.push_back("_id".to_string());
        }

        use futures_util::StreamExt;
        while let Some(doc) = cursor.next().await {
            if let Ok(doc) = doc {
                for key in doc.keys() {
                    if seen.insert(key.to_string()) {
                        field_set.push_back(key.to_string());
                    }
                }
            }
        }

        Ok(field_set
            .into_iter()
            .map(|name| ColumnInfo {
                is_pk: name == "_id",
                data_type: if name == "_id" {
                    "ObjectId".into()
                } else {
                    "mixed".into()
                },
                nullable: name != "_id",
                name,
            })
            .collect())
    }

    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
        self.describe_schema_in(None).await
    }

    async fn describe_schema_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<Vec<TableSchemaInfo>, AppError> {
        let collections = self.list_tables_in(namespace).await?;
        let mut schemas = Vec::with_capacity(collections.len());
        for t in collections {
            let columns = self
                .describe_table_in(namespace, &t.name)
                .await
                .unwrap_or_else(|_| {
                    vec![ColumnInfo {
                        name: "_id".to_string(),
                        data_type: "ObjectId".to_string(),
                        nullable: false,
                        is_pk: true,
                    }]
                });
            let indexes = self
                .list_indexes_in(namespace, &t.name)
                .await
                .map_err(|e| {
                    AppError::new(format!("failed to list indexes of \"{}\": {e}", t.name))
                })?
                .into_iter()
                .filter(|idx| idx.name != "_id_")
                .collect();
            schemas.push(TableSchemaInfo {
                table_name: t.name,
                columns,
                indexes,
                foreign_keys: Vec::new(),
            });
        }
        Ok(schemas)
    }

    async fn get_refactor_preview(
        &self,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        let generated_ddl = refactor_mql(table, column, new_name);

        Ok(RefactorPreview {
            dependencies: vec![],
            generated_ddl,
        })
    }

    async fn execute_schema_script_in(
        &self,
        namespace: Option<&str>,
        script: &str,
    ) -> Result<(), AppError> {
        let db = self.resolve_db(namespace);
        self.run_mql(&db, script).await.map(|_| ())
    }

    async fn list_indexes(&self, table: &str) -> Result<Vec<IndexInfo>, AppError> {
        self.list_indexes_in(None, table).await
    }

    async fn list_indexes_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<IndexInfo>, AppError> {
        use futures_util::StreamExt;
        use mongodb::bson::Bson;
        use mongodb::bson::Document;

        let coll: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(namespace))
            .collection(table);
        let mut cursor = coll
            .list_indexes()
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let mut indexes = Vec::new();
        while let Some(model) = cursor.next().await {
            let model = model.map_err(|e| AppError::new(e.to_string()))?;
            let name = model
                .options
                .as_ref()
                .and_then(|o| o.name.as_deref())
                .unwrap_or("unknown")
                .to_string();
            let is_unique = model
                .options
                .as_ref()
                .and_then(|o| o.unique)
                .unwrap_or(false);
            let columns = model
                .keys
                .iter()
                .map(|(k, v)| {
                    let dir = match v {
                        Bson::Int32(1) | Bson::Int64(1) => "asc".to_string(),
                        Bson::Int32(-1) | Bson::Int64(-1) => "desc".to_string(),
                        Bson::String(kind) => kind.clone(),
                        other => other.to_string(),
                    };
                    format!("{}: {}", k, dir)
                })
                .collect::<Vec<_>>()
                .join(", ");
            indexes.push(IndexInfo {
                name,
                columns,
                is_unique,
                index_type: "compound".to_string(),
                // Raw key document, so sync scripts keep text/hashed/2dsphere key types.
                definition: Some(
                    Bson::Document(model.keys.clone())
                        .into_relaxed_extjson()
                        .to_string(),
                ),
            });
        }
        Ok(indexes)
    }

    async fn stream_table(
        &self,
        namespace: Option<&str>,
        table: &str,
        batch_size: usize,
        tx: &ChunkSender,
    ) -> Result<u64, AppError> {
        use futures_util::StreamExt;

        let db = self.resolve_db(namespace);
        let coll: mongodb::Collection<Document> = self.client.database(&db).collection(table);
        let cursor_batch = u32::try_from(batch_size).unwrap_or(u32::MAX);
        let mut cursor = coll
            .find(mongodb::bson::doc! {})
            .batch_size(cursor_batch)
            .await?;

        let mut batcher = RecordBatcher::new(tx, batch_size);
        while let Some(doc) = cursor.next().await {
            let record = doc?
                .iter()
                .map(|(key, value)| (Arc::from(key.as_str()), bson_to_json(value)))
                .collect();
            batcher.push(record).await?;
        }
        batcher.finish().await
    }

    async fn count_rows(&self, table: &str) -> Result<u64, AppError> {
        self.count_rows_in(None, table).await
    }

    async fn count_rows_in(&self, namespace: Option<&str>, table: &str) -> Result<u64, AppError> {
        let coll: mongodb::Collection<Document> = self
            .client
            .database(&self.resolve_db(namespace))
            .collection(table);
        coll.estimated_document_count()
            .await
            .map_err(|e| AppError::new(e.to_string()))
    }

    async fn run_query(&self, sql: &str) -> Result<QueryResult, AppError> {
        self.run_query_in(None, sql).await
    }

    async fn run_query_in(
        &self,
        namespace: Option<&str>,
        sql: &str,
    ) -> Result<QueryResult, AppError> {
        use futures_util::StreamExt;
        use mongodb::bson::{doc, Document};

        let db = self.resolve_db(namespace);

        let cleaned = crate::drivers::strip_leading_comments(sql).trim();
        if cleaned.starts_with("db.") {
            return self.run_mql(&db, cleaned).await;
        }

        let parsed = parse_mongo_select(cleaned).ok_or_else(|| {
            AppError::new(
                "MongoDB queries must be MQL, e.g. db.<collection>.find({\"field\": \"value\"})",
            )
        })?;

        let collection: mongodb::Collection<Document> =
            self.client.database(&db).collection(&parsed.collection);

        // Build find options
        let mut find = collection.find(doc! {});
        find = find
            .limit(clamp_find_limit(
                i64::from(parsed.limit),
                DEFAULT_COLLECTION_PAGE_LIMIT,
            ))
            .skip(u64::from(parsed.skip));
        if let Some(field) = &parsed.sort_field {
            let direction = if parsed.sort_asc { 1i32 } else { -1i32 };
            find = find.sort(doc! { field: direction });
        }

        let mut cursor = find.await.map_err(|e| AppError::new(e.to_string()))?;

        let mut all_docs: Vec<Document> = Vec::new();
        while let Some(doc) = cursor.next().await {
            all_docs.push(doc.map_err(|e| AppError::new(e.to_string()))?);
        }

        Ok(docs_to_result(all_docs))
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
        use futures_util::StreamExt;
        use mongodb::bson::{doc, Document};

        let db = self.current_db();
        let collection: mongodb::Collection<Document> = self.client.database(&db).collection(table);
        let safe_limit = i64::try_from(limit).unwrap_or(50_000).max(1);
        let mut cursor = collection
            .find(doc! {})
            .sort(doc! { "_id": 1 })
            .limit(safe_limit)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;

        let mut all_docs: Vec<Document> = Vec::new();
        while let Some(doc) = cursor.next().await {
            all_docs.push(doc.map_err(|e| AppError::new(e.to_string()))?);
        }
        Ok(docs_to_result(all_docs))
    }

    async fn insert_document(&self, input: InsertDocumentInput) -> Result<QueryResult, AppError> {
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

    async fn update_documents(&self, input: UpdateDocumentInput) -> Result<QueryResult, AppError> {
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

    async fn delete_documents(&self, input: DeleteDocumentInput) -> Result<QueryResult, AppError> {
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

    async fn replace_document(&self, input: ReplaceDocumentInput) -> Result<QueryResult, AppError> {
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
    async fn query_collection(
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
    async fn query_collection_in(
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

    async fn count_documents(&self, table: &str, filter_json: &str) -> Result<u64, AppError> {
        self.count_documents_in(None, table, filter_json).await
    }

    async fn count_documents_in(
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

    async fn aggregate(
        &self,
        collection: &str,
        pipeline_json: &str,
    ) -> Result<QueryResult, AppError> {
        self.aggregate_in(None, collection, pipeline_json).await
    }

    async fn aggregate_in(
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

    async fn insert_row(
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

    async fn update_row(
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

    async fn delete_row(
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

    async fn apply_batch_edits(&self, input: BatchEditInput) -> Result<QueryResult, AppError> {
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

    async fn fetch_rows_by_pk(
        &self,
        table: &str,
        pk_column: &str,
        pk_values: &[serde_json::Value],
    ) -> Result<QueryResult, AppError> {
        self.fetch_rows_by_pk_in(None, table, pk_column, pk_values)
            .await
    }

    async fn fetch_rows_by_pk_in(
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

    async fn bulk_insert(
        &self,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        self.bulk_insert_in(None, table, columns, rows).await
    }

    async fn bulk_insert_in(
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
                    let bson_val = try_json_to_bson(&row[i])?;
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

    async fn generate_logical_dump(&self) -> Result<String, AppError> {
        self.generate_logical_dump_in(None).await
    }

    async fn generate_logical_dump_in(&self, namespace: Option<&str>) -> Result<String, AppError> {
        let mut buf = Vec::new();
        self.write_logical_dump_to_writer(namespace, &mut buf)
            .await?;
        String::from_utf8(buf).map_err(|e| AppError::new(e.to_string()))
    }

    async fn backup_to_path(&self, output_path: &std::path::Path) -> Result<(), AppError> {
        self.backup_to_path_in(None, output_path).await
    }

    async fn backup_to_path_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
    ) -> Result<(), AppError> {
        let cancellation = crate::backup_cancellation::BackupCancellation::default();
        self.backup_to_path_cancellable_in(namespace, output_path, &cancellation)
            .await
    }

    async fn backup_to_path_cancellable_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
    ) -> Result<(), AppError> {
        let file = tokio::fs::File::create(output_path)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        let mut writer = crate::backup_cancellation::CancellableWriter::new(
            tokio::io::BufWriter::new(file),
            cancellation,
        );
        self.write_logical_dump_to_writer(namespace, &mut writer)
            .await?;
        tokio::io::AsyncWriteExt::flush(&mut writer)
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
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
        let last_statement = statements.iter().rposition(|stmt| {
            !crate::drivers::strip_leading_comments(stmt)
                .trim()
                .is_empty()
        });

        let mut current_coll: Option<String> = None;
        let mut pending_docs: Vec<Document> = Vec::new();
        let mut pending_indices: Vec<usize> = Vec::new();

        for (i, stmt) in statements.iter().enumerate() {
            if crate::restore_cancellation::cancelled(cancellation) {
                return Ok(outcome.cancelled());
            }
            let trimmed = crate::drivers::strip_leading_comments(stmt).trim();
            if trimmed.is_empty() {
                on_progress(i + 1);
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

                match parse_json_doc(&json_str) {
                    Ok(doc) => {
                        pending_docs.push(doc);
                        pending_indices.push(i);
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
                if let Err(e) = self.run_mql(&db_name, trimmed).await {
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

pub(crate) fn parse_mongo_insert_statement(stmt: &str) -> Option<(String, String)> {
    let (collection, calls) = parse_mql_chain(stmt)?;
    if calls.len() != 1 {
        return None;
    }
    let call = &calls[0];
    if call.method == "insert" || call.method == "insertOne" {
        Some((collection, call.args.clone()))
    } else {
        None
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use crate::db;
    use crate::drivers::Driver;
    use crate::model::ConnectionConfig;

    #[test]
    fn test_parse_mongo_insert_statement() {
        let stmt = "db.users.insert({\"name\": \"Alice\", \"age\": 30});";
        let (coll, json_str) = parse_mongo_insert_statement(stmt).unwrap();
        assert_eq!(coll, "users");
        assert_eq!(json_str, "{\"name\": \"Alice\", \"age\": 30}");

        let stmt2 = "db.orders.insertOne({ \"id\": 1 });";
        let (coll2, json_str2) = parse_mongo_insert_statement(stmt2).unwrap();
        assert_eq!(coll2, "orders");
        assert_eq!(json_str2, "{ \"id\": 1 }");

        let stmt3 = "db.getCollection(\"audit.logs\").insertOne({ \"id\": 2 });";
        let (coll3, json_str3) = parse_mongo_insert_statement(stmt3).unwrap();
        assert_eq!(coll3, "audit.logs");
        assert_eq!(json_str3, "{ \"id\": 2 }");

        let non_insert = "db.users.find({})";
        assert!(parse_mongo_insert_statement(non_insert).is_none());
    }

    #[tokio::test]
    async fn mongo_resolve_db_interleaved_and_concurrent_namespaces() {
        let client = mongodb::Client::with_uri_str("mongodb://localhost:27017")
            .await
            .expect("lazy mongo client");
        let driver = std::sync::Arc::new(MongoDriver::new(client, "default_db".to_string()));

        assert_eq!(driver.resolve_db(None), "default_db");
        assert_eq!(driver.resolve_db(Some("")), "default_db");
        assert_eq!(driver.resolve_db(Some("  ")), "default_db");
        assert_eq!(driver.resolve_db(Some("analytics")), "analytics");
        assert_eq!(driver.resolve_db(Some("db.with.dot")), "db.with.dot");

        let mut handles = Vec::new();
        for idx in 0..8 {
            let d = std::sync::Arc::clone(&driver);
            handles.push(tokio::spawn(async move {
                let target = if idx % 2 == 0 {
                    "tenant_alpha"
                } else {
                    "tenant.beta"
                };
                assert_eq!(d.resolve_db(Some(target)), target);
            }));
        }
        driver.set_database("switched_db").await.unwrap();
        for h in handles {
            h.await.unwrap();
        }
        assert_eq!(driver.resolve_db(None), "switched_db");
        assert_eq!(driver.current_namespace(), Some("switched_db".to_string()));
    }

    fn mongo_config() -> ConnectionConfig {
        ConnectionConfig {
            id: "test-mongo".into(),
            name: "Test Mongo".into(),
            db_type: "mongodb".into(),
            host: "localhost".into(),
            port: 27017,
            database: "test".into(),
            username: String::new(),
            password: String::new(),
            connection_string: "mongodb://localhost:27017".into(),
            ssh_tunnel: None,
            ssl: None,
            advanced: None,
            schema_filter: None,
            group: None,
        }
    }

    #[tokio::test]
    async fn mongo_live_connection() {
        if std::env::var("TOOLSQL_TEST_MONGO").is_err() {
            eprintln!("SKIP mongo_live_connection (set TOOLSQL_TEST_MONGO=1 to run)");
            return;
        }

        let config = mongo_config();
        let (client, _default_db) = db::connect_mongo(&config.connection_string)
            .await
            .expect("connect_mongo failed");
        let driver = MongoDriver::new(client, config.database.clone());

        // ping
        driver.ping().await.expect("ping failed");
        eprintln!("[OK] ping               -> healthy");

        // list_databases
        let dbs = driver
            .list_databases()
            .await
            .expect("list_databases failed");
        eprintln!("[OK] list_databases     -> {} entries", dbs.len());

        // list_schemas
        let schemas = driver.list_schemas().await.expect("list_schemas failed");
        eprintln!("[OK] list_schemas      -> {} entries", schemas.len());

        // set_database and list_tables
        if !dbs.is_empty() {
            driver
                .set_database(&dbs[0])
                .await
                .expect("set_database failed");
            eprintln!("[OK] set_database      -> switched to {}", dbs[0]);

            let tables = driver.list_tables().await.expect("list_tables failed");
            eprintln!("[OK] list_tables      -> {} collections", tables.len());

            if !tables.is_empty() {
                let first_table = &tables[0].name;
                eprintln!("[OK] Testing collection: {}", first_table);

                // describe_table
                let columns = driver
                    .describe_table(first_table)
                    .await
                    .expect("describe_table failed");
                eprintln!("[OK] describe_table    -> {} columns", columns.len());

                // list_indexes
                let indexes = driver
                    .list_indexes(first_table)
                    .await
                    .expect("list_indexes failed");
                eprintln!("[OK] list_indexes     -> {} indexes", indexes.len());
            }
        }

        eprintln!("[OK] All MongoDB tests passed!");
    }
}
