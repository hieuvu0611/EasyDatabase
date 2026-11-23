use std::collections::{HashMap, HashSet};

use mongodb::bson::{self, Bson, Document};
use mongodb::options::CreateCollectionOptions;

use super::{extract_parens, parse_json_doc, parse_json_docs_array};
use super::{parse_mql_chain, split_top_level_comma, MongoDriver};
use crate::drivers::strip_leading_comments;
use crate::error::AppError;

pub(crate) fn parse_mongo_insert_statement(stmt: &str) -> Option<(String, String)> {
    let (collection, calls) = parse_mql_chain(stmt)?;
    if calls.len() != 1 {
        return None;
    }
    let call = &calls[0];
    if call.method == "insert" || call.method == "insertOne" || call.method == "insertMany" {
        let payload = split_top_level_comma(&call.args).into_iter().next()?;
        Some((collection, payload))
    } else {
        None
    }
}

const VIEW_CATALOG: &str = "system.views";
/// Cap each streamed MongoDB `insert_many` batch at 1000 docs or 4 MiB of raw JSON.
const MONGO_RESTORE_BATCH_DOCS: usize = 1000;
const MONGO_RESTORE_BATCH_BYTES: usize = 4 * 1024 * 1024;

/// Streaming O(1)-RAM scan collecting only legacy `system.views` view names so their
/// dumped result rows can be skipped without holding the backup file in memory.
pub(super) fn scan_legacy_view_names_from_reader<R: std::io::BufRead>(
    reader: R,
) -> Result<HashSet<String>, AppError> {
    let mut parser = crate::backup_parser::BackupStatementReader::new(reader);
    let mut views = HashSet::new();
    while let Some(stmt) = parser
        .next_statement()
        .map_err(|e| AppError::new(format!("Failed to scan backup file: {e}")))?
    {
        if !stmt.sql.contains(VIEW_CATALOG) {
            continue;
        }
        if let Some((collection, payload)) =
            parse_mongo_insert_statement(strip_leading_comments(&stmt.sql))
        {
            if collection != VIEW_CATALOG {
                continue;
            }
            let definitions = parse_json_docs_array(&payload)?;
            let [definition] = definitions.as_slice() else {
                return Err(AppError::new(
                    "Expected one MongoDB view definition per backup statement",
                ));
            };
            let (name, _options) = read_legacy_view(definition.clone())?;
            views.insert(name);
        }
    }
    Ok(views)
}

/// Rewrite a legacy `system.views` insert into `db.createCollection(...)`, skip result rows
/// dumped for legacy views (`Ok(None)`), or pass through normal statements.
pub(super) fn rewrite_legacy_statement<'a>(
    statement: &'a str,
    legacy_views: &HashSet<String>,
) -> Result<Option<std::borrow::Cow<'a, str>>, AppError> {
    if legacy_views.is_empty() {
        return Ok(Some(std::borrow::Cow::Borrowed(statement)));
    }
    let cleaned = strip_leading_comments(statement);
    if let Some((collection, payload)) = parse_mongo_insert_statement(cleaned) {
        if collection == VIEW_CATALOG {
            let definitions = parse_json_docs_array(&payload)?;
            let [definition] = definitions.as_slice() else {
                return Err(AppError::new(
                    "Expected one MongoDB view definition per backup statement",
                ));
            };
            let (name, options) = read_legacy_view(definition.clone())?;
            return Ok(Some(std::borrow::Cow::Owned(format_view_creation(
                &name, &options,
            )?)));
        }
        if legacy_views.contains(&collection) {
            return Ok(None);
        }
    }
    Ok(Some(std::borrow::Cow::Borrowed(statement)))
}

pub(super) fn format_view_creation(
    name: &str,
    options: &CreateCollectionOptions,
) -> Result<String, AppError> {
    let options = bson::to_document(options)
        .map_err(|err| AppError::new(format!("Failed to encode MongoDB view {name}: {err}")))?;
    Ok(format!(
        "db.createCollection({}, {});\n",
        serde_json::json!(name),
        Bson::Document(options).into_canonical_extjson(),
    ))
}

fn read_legacy_view(mut metadata: Document) -> Result<(String, CreateCollectionOptions), AppError> {
    let id = metadata.remove("_id").and_then(|value| match value {
        Bson::String(id) => Some(id),
        _ => None,
    });
    let (_, view) = id
        .as_deref()
        .and_then(|id| id.split_once('.'))
        .filter(|(db, view)| !db.is_empty() && !view.is_empty())
        .ok_or_else(|| AppError::new("Invalid MongoDB view namespace in legacy backup"))?;
    Ok((view.to_owned(), view_options(view, metadata)?))
}

fn view_options(name: &str, options: Document) -> Result<CreateCollectionOptions, AppError> {
    let options: CreateCollectionOptions = bson::from_document(options)
        .map_err(|err| AppError::new(format!("Invalid options for MongoDB view {name}: {err}")))?;
    if options.view_on.as_deref().is_none_or(str::is_empty) {
        return Err(AppError::new(format!(
            "MongoDB view {name} is missing its source collection"
        )));
    }
    Ok(options)
}

/// Older EasyDatabase backups wrote view definitions as catalog inserts and dumped
/// query results from the views as collections. Restore each definition and skip its result rows.
pub(super) fn legacy_view_replacements(
    statements: &[String],
) -> Result<HashMap<usize, String>, AppError> {
    let mut replacements = HashMap::new();
    let mut views = HashSet::new();
    for (index, statement) in statements.iter().enumerate() {
        if !statement.contains(VIEW_CATALOG) {
            continue;
        }
        if let Some((collection, payload)) =
            parse_mongo_insert_statement(strip_leading_comments(statement))
        {
            if collection != VIEW_CATALOG {
                continue;
            }
            // The legacy writer emits one insert statement per catalog record.
            let definitions = parse_json_docs_array(&payload)?;
            let [definition] = definitions.as_slice() else {
                return Err(AppError::new(
                    "Expected one MongoDB view definition per backup statement",
                ));
            };
            let (name, options) = read_legacy_view(definition.clone())?;
            replacements.insert(index, format_view_creation(&name, &options)?);
            views.insert(name);
        }
    }
    if !views.is_empty() {
        for (index, statement) in statements.iter().enumerate() {
            if parse_mongo_insert_statement(strip_leading_comments(statement))
                .is_some_and(|(collection, _)| views.contains(&collection))
            {
                replacements.insert(index, String::new());
            }
        }
    }
    Ok(replacements)
}

fn parse_view_creation(
    statement: &str,
) -> Result<Option<(String, CreateCollectionOptions)>, AppError> {
    let Some(after) = statement.strip_prefix("db.createCollection") else {
        return Ok(None);
    };
    let Some((args, rest)) = extract_parens(after.trim_start()) else {
        return Ok(None);
    };
    let parts = split_top_level_comma(&args);
    let [name, options] = parts.as_slice() else {
        return Ok(None);
    };
    if !rest.trim().trim_end_matches(';').trim().is_empty() {
        return Ok(None);
    }
    let name: String = serde_json::from_str(name)
        .map_err(|err| AppError::new(format!("Invalid MongoDB view name: {err}")))?;
    let options = view_options(&name, parse_json_doc(options)?)?;
    Ok(Some((name, options)))
}

impl MongoDriver {
    pub(super) async fn run_restore_statement(
        &self,
        database: &mongodb::Database,
        statement: &str,
    ) -> Result<(), AppError> {
        if let Some((name, options)) = parse_view_creation(statement)? {
            database
                .create_collection(name)
                .with_options(options)
                .await?;
        } else {
            self.run_mql(database.name(), statement).await?;
        }
        Ok(())
    }

    pub(super) async fn driver_restore_from_path_in(
        &self,
        namespace: Option<&str>,
        file_path: &std::path::Path,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<std::sync::Arc<crate::restore_cancellation::RestoreCancellation>>,
    ) -> Result<crate::drivers::ScriptOutcome, AppError> {
        if crate::restore_cancellation::cancelled(cancellation.as_deref()) {
            return Ok(crate::drivers::ScriptOutcome::default().cancelled());
        }
        let scan_path = file_path.to_path_buf();
        let legacy_views = tokio::task::spawn_blocking(move || {
            let file = std::fs::File::open(&scan_path)
                .map_err(|e| AppError::new(format!("Failed to open backup file: {e}")))?;
            scan_legacy_view_names_from_reader(std::io::BufReader::with_capacity(1 << 20, file))
        })
        .await
        .map_err(|e| AppError::new(format!("Backup scan task failed: {e}")))??;

        let (rx, producer) =
            crate::drivers::spawn_backup_statement_stream(file_path, cancellation.clone())?;
        let outcome = self
            .execute_script_stream_with_legacy_views(
                namespace,
                rx,
                &legacy_views,
                continue_on_error,
                on_progress,
                cancellation.as_deref(),
            )
            .await;
        crate::drivers::join_backup_statement_stream(producer, outcome).await
    }

    pub(super) async fn driver_execute_script_stream_in(
        &self,
        namespace: Option<&str>,
        statements: crate::drivers::RestoreStatementRx,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<crate::drivers::ScriptOutcome, AppError> {
        let empty = HashSet::new();
        self.execute_script_stream_with_legacy_views(
            namespace,
            statements,
            &empty,
            continue_on_error,
            on_progress,
            cancellation,
        )
        .await
    }

    async fn execute_script_stream_with_legacy_views(
        &self,
        namespace: Option<&str>,
        mut statements: crate::drivers::RestoreStatementRx,
        legacy_views: &HashSet<String>,
        continue_on_error: bool,
        on_progress: &(dyn Fn(usize, u64) + Send + Sync),
        cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
    ) -> Result<crate::drivers::ScriptOutcome, AppError> {
        let db_name = self.resolve_db(namespace);
        let db = self.client.database(&db_name);
        let mut outcome = crate::drivers::ScriptOutcome::default();

        let mut current_coll: Option<String> = None;
        let mut pending_docs: Vec<Document> = Vec::new();
        let mut pending_bytes: usize = 0;
        let mut pending_progress: Vec<(usize, u64)> = Vec::new();
        let mut count = 0usize;

        while let Some(parsed) = statements.recv().await {
            if crate::restore_cancellation::cancelled(cancellation) {
                return Ok(outcome.cancelled());
            }
            count += 1;
            let bytes_read = parsed.bytes_read;
            let Some(rewritten) = rewrite_legacy_statement(&parsed.sql, legacy_views)? else {
                if pending_docs.is_empty() {
                    on_progress(count, bytes_read);
                } else {
                    pending_progress.push((count, bytes_read));
                }
                continue;
            };
            let trimmed = strip_leading_comments(rewritten.as_ref()).trim();
            if trimmed.is_empty() {
                if pending_docs.is_empty() {
                    on_progress(count, bytes_read);
                } else {
                    pending_progress.push((count, bytes_read));
                }
                continue;
            }

            if let Some((coll, json_str)) = parse_mongo_insert_statement(trimmed) {
                if current_coll.as_deref() != Some(coll.as_str())
                    || pending_docs.len() >= MONGO_RESTORE_BATCH_DOCS
                    || pending_bytes >= MONGO_RESTORE_BATCH_BYTES
                {
                    flush_mongo_restore_batch(
                        &db,
                        &current_coll,
                        &mut pending_docs,
                        &mut pending_bytes,
                        &mut pending_progress,
                        continue_on_error,
                        &mut outcome,
                        on_progress,
                    )
                    .await?;
                    current_coll = Some(coll);
                }

                let json_len = json_str.len();
                match parse_json_docs_array(&json_str) {
                    Ok(docs) => {
                        if docs.is_empty() {
                            on_progress(count, bytes_read);
                        } else {
                            pending_docs.extend(docs);
                            pending_bytes = pending_bytes.saturating_add(json_len);
                            pending_progress.push((count, bytes_read));
                        }
                    }
                    Err(e) => {
                        let msg = format!("Error at statement {count}: {e}");
                        if !continue_on_error {
                            return Err(AppError::new(msg));
                        }
                        outcome = outcome.with_error(msg);
                        on_progress(count, bytes_read);
                    }
                }
            } else {
                flush_mongo_restore_batch(
                    &db,
                    &current_coll,
                    &mut pending_docs,
                    &mut pending_bytes,
                    &mut pending_progress,
                    continue_on_error,
                    &mut outcome,
                    on_progress,
                )
                .await?;
                current_coll = None;

                if crate::restore_cancellation::cancelled(cancellation) {
                    return Ok(outcome.cancelled());
                }
                if let Err(e) = self.run_restore_statement(&db, trimmed).await {
                    let msg = format!("Error at statement {count}: {e}");
                    if !continue_on_error {
                        return Err(AppError::new(msg));
                    }
                    outcome = outcome.with_error(msg);
                }
                on_progress(count, bytes_read);
            }
        }

        if crate::restore_cancellation::cancelled(cancellation) {
            return Ok(outcome.cancelled());
        }
        if !crate::restore_cancellation::begin_finish(cancellation) {
            return Ok(outcome.cancelled());
        }
        flush_mongo_restore_batch(
            &db,
            &current_coll,
            &mut pending_docs,
            &mut pending_bytes,
            &mut pending_progress,
            continue_on_error,
            &mut outcome,
            on_progress,
        )
        .await?;
        Ok(outcome)
    }
}

#[allow(clippy::too_many_arguments)]
async fn flush_mongo_restore_batch(
    db: &mongodb::Database,
    current_coll: &Option<String>,
    pending_docs: &mut Vec<Document>,
    pending_bytes: &mut usize,
    pending_progress: &mut Vec<(usize, u64)>,
    continue_on_error: bool,
    outcome: &mut crate::drivers::ScriptOutcome,
    on_progress: &(dyn Fn(usize, u64) + Send + Sync),
) -> Result<(), AppError> {
    if let Some(ref c) = current_coll {
        if !pending_docs.is_empty() {
            let collection: mongodb::Collection<Document> = db.collection(c);
            let docs = std::mem::take(pending_docs);
            *pending_bytes = 0;
            if let Err(e) = collection.insert_many(docs).await {
                let msg = format!("Batch insert error in {c}: {e}");
                if !continue_on_error {
                    return Err(AppError::new(msg));
                }
                *outcome = std::mem::take(outcome).with_error(msg);
            }
            for (idx, bytes) in pending_progress.drain(..) {
                on_progress(idx, bytes);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use std::io::{BufReader, Cursor};

    #[test]
    fn scans_and_rewrites_legacy_views_in_streaming_mode() {
        let dump = r#"
db.orders_view.insert({"_id": 1, "total": 99});
db.orders.insert({"_id": 1, "total": 99});
db.getCollection("system.views").insert({"_id": "shop.orders_view", "viewOn": "orders", "pipeline": []});
"#;
        let views =
            scan_legacy_view_names_from_reader(BufReader::new(Cursor::new(dump.as_bytes())))
                .unwrap();
        assert!(views.contains("orders_view"));
        assert_eq!(views.len(), 1);

        assert!(
            rewrite_legacy_statement(r#"db.orders_view.insert({"_id": 1})"#, &views)
                .unwrap()
                .is_none()
        );
        let kept = rewrite_legacy_statement(r#"db.orders.insert({"_id": 1})"#, &views)
            .unwrap()
            .unwrap();
        assert_eq!(kept, r#"db.orders.insert({"_id": 1})"#);
        let created = rewrite_legacy_statement(
            r#"db.getCollection("system.views").insert({"_id": "shop.orders_view", "viewOn": "orders", "pipeline": []})"#,
            &views,
        )
        .unwrap()
        .unwrap();
        assert!(created.starts_with(r#"db.createCollection("orders_view""#));
    }
}
