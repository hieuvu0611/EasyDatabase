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
}

#[path = "mongo_backup.rs"]
mod mongo_backup;
#[path = "mongo_mql.rs"]
mod mongo_mql;
#[path = "mongo_ops.rs"]
mod mongo_ops;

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
        self.driver_insert_document(input).await
    }

    async fn update_documents(&self, input: UpdateDocumentInput) -> Result<QueryResult, AppError> {
        self.driver_update_documents(input).await
    }

    async fn delete_documents(&self, input: DeleteDocumentInput) -> Result<QueryResult, AppError> {
        self.driver_delete_documents(input).await
    }

    async fn replace_document(&self, input: ReplaceDocumentInput) -> Result<QueryResult, AppError> {
        self.driver_replace_document(input).await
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
        self.driver_query_collection(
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
        self.driver_query_collection_in(
            namespace,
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

    async fn count_documents(&self, table: &str, filter_json: &str) -> Result<u64, AppError> {
        self.driver_count_documents(table, filter_json).await
    }

    async fn count_documents_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        filter_json: &str,
    ) -> Result<u64, AppError> {
        self.driver_count_documents_in(namespace, table, filter_json)
            .await
    }

    async fn aggregate(
        &self,
        collection: &str,
        pipeline_json: &str,
    ) -> Result<QueryResult, AppError> {
        self.driver_aggregate(collection, pipeline_json).await
    }

    async fn aggregate_in(
        &self,
        namespace: Option<&str>,
        collection: &str,
        pipeline_json: &str,
    ) -> Result<QueryResult, AppError> {
        self.driver_aggregate_in(namespace, collection, pipeline_json)
            .await
    }

    async fn insert_row(
        &self,
        input: crate::model::InsertRowInput,
    ) -> Result<QueryResult, AppError> {
        self.driver_insert_row(input).await
    }

    async fn update_row(
        &self,
        input: crate::model::UpdateRowInput,
    ) -> Result<QueryResult, AppError> {
        self.driver_update_row(input).await
    }

    async fn delete_row(
        &self,
        input: crate::model::DeleteRowInput,
    ) -> Result<QueryResult, AppError> {
        self.driver_delete_row(input).await
    }

    async fn apply_batch_edits(&self, input: BatchEditInput) -> Result<QueryResult, AppError> {
        self.driver_apply_batch_edits(input).await
    }

    async fn fetch_rows_by_pk(
        &self,
        table: &str,
        pk_column: &str,
        pk_values: &[serde_json::Value],
    ) -> Result<QueryResult, AppError> {
        self.driver_fetch_rows_by_pk(table, pk_column, pk_values)
            .await
    }

    async fn fetch_rows_by_pk_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        pk_column: &str,
        pk_values: &[serde_json::Value],
    ) -> Result<QueryResult, AppError> {
        self.driver_fetch_rows_by_pk_in(namespace, table, pk_column, pk_values)
            .await
    }

    async fn bulk_insert(
        &self,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        self.driver_bulk_insert(table, columns, rows).await
    }

    async fn bulk_insert_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        columns: &[String],
        rows: Vec<Vec<serde_json::Value>>,
    ) -> Result<(), AppError> {
        self.driver_bulk_insert_in(namespace, table, columns, rows)
            .await
    }

    async fn generate_logical_dump(&self) -> Result<String, AppError> {
        self.driver_generate_logical_dump().await
    }

    async fn generate_logical_dump_in(&self, namespace: Option<&str>) -> Result<String, AppError> {
        self.driver_generate_logical_dump_in(namespace).await
    }

    async fn backup_to_path(&self, output_path: &std::path::Path) -> Result<(), AppError> {
        self.driver_backup_to_path(output_path).await
    }

    async fn backup_to_path_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
    ) -> Result<(), AppError> {
        self.driver_backup_to_path_in(namespace, output_path).await
    }

    async fn backup_to_path_cancellable_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
    ) -> Result<(), AppError> {
        self.driver_backup_to_path_cancellable_in(namespace, output_path, cancellation)
            .await
    }

    async fn backup_to_path_cancellable_with_progress_in(
        &self,
        namespace: Option<&str>,
        output_path: &std::path::Path,
        cancellation: &crate::backup_cancellation::BackupCancellation,
        on_progress: &(dyn Fn(crate::drivers::BackupProgress) + Send + Sync),
    ) -> Result<(), AppError> {
        self.driver_backup_to_path_cancellable_with_progress_in(
            namespace,
            output_path,
            cancellation,
            on_progress,
        )
        .await
    }

    async fn execute_script(
        &self,
        statements: &[String],
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize) + Send + Sync),
    ) -> Result<ScriptOutcome, AppError> {
        self.driver_execute_script(statements, continue_on_error, on_progress)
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
        self.driver_execute_script_in(
            namespace,
            statements,
            continue_on_error,
            on_progress,
            cancellation,
        )
        .await
    }

    async fn execute_script_stream_in(
        &self,
        namespace: Option<&str>,
        statements: crate::drivers::RestoreStatementRx,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<ScriptOutcome, AppError> {
        self.driver_execute_script_stream_in(
            namespace,
            statements,
            continue_on_error,
            on_progress,
            cancellation,
        )
        .await
    }

    async fn restore_from_path_in(
        &self,
        namespace: Option<&str>,
        file_path: &std::path::Path,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<std::sync::Arc<crate::restore_cancellation::RestoreCancellation>>,
    ) -> Result<ScriptOutcome, AppError> {
        self.driver_restore_from_path_in(
            namespace,
            file_path,
            continue_on_error,
            on_progress,
            cancellation,
        )
        .await
    }

    fn is_read_only_query(&self, query: &str) -> bool {
        super::is_read_only_mongo(query)
    }

    async fn clear_table_in(&self, namespace: Option<&str>, table: &str) -> Result<(), AppError> {
        let db = self.client.database(&self.resolve_db(namespace));
        db.collection::<Document>(table)
            .delete_many(Document::new())
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }

    async fn drop_table_in(&self, namespace: Option<&str>, table: &str) -> Result<(), AppError> {
        let db = self.client.database(&self.resolve_db(namespace));
        db.collection::<Document>(table)
            .drop()
            .await
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(())
    }
}

pub(crate) use self::mongo_backup::parse_mongo_insert_statement;

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
#[path = "mongo_tests.rs"]
mod tests;
