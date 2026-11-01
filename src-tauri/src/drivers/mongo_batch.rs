use crate::drivers::mongo_bson::{coerce_pk_bson, json_map_to_doc, try_json_to_bson};
use crate::error::AppError;
use crate::model::{BatchEditInput, DeleteRowInput, QueryResult, StatementLog, UpdateRowInput};
use mongodb::bson::{doc, Document};
use mongodb::{Client, Collection};

#[derive(Debug, Clone)]
pub struct PreparedMongoUpdate {
    pub pk_column: String,
    pub pk_display: String,
    pub filter: Document,
    pub update: Document,
    pub has_expected: bool,
}

#[derive(Debug, Clone)]
pub struct PreparedMongoDelete {
    pub filter: Document,
}

#[derive(Debug, Clone, Default)]
pub struct PreparedMongoBatch {
    pub updates: Vec<PreparedMongoUpdate>,
    pub deletes: Vec<PreparedMongoDelete>,
    pub inserts: Vec<Document>,
}

impl PreparedMongoBatch {
    pub fn is_empty(&self) -> bool {
        self.updates.is_empty() && self.deletes.is_empty() && self.inserts.is_empty()
    }
}

/// Build a MongoDB filter document for `UpdateRowInput`, combining the coerced primary key
/// with NULL-safe `$eq` predicates for every column in `input.expected`.
pub fn build_mongo_update_filter(input: &UpdateRowInput) -> Result<Document, AppError> {
    let raw_pk = try_json_to_bson(&input.pk_value)?;
    let pk_bson = coerce_pk_bson(&input.pk_column, raw_pk);
    let mut filter = doc! { &input.pk_column: pk_bson };

    for (col, expected_val) in &input.expected {
        if col == &input.pk_column {
            continue;
        }
        let expected_bson = try_json_to_bson(expected_val)?;
        filter.insert(col.clone(), doc! { "$eq": expected_bson });
    }
    Ok(filter)
}

/// Build the `$set` update document for `UpdateRowInput`.
pub fn build_mongo_update_doc(input: &UpdateRowInput) -> Result<Document, AppError> {
    let mut set_doc = json_map_to_doc(&input.values)?;
    if input.pk_column == "_id" {
        set_doc.remove("_id");
    }
    if set_doc.is_empty() {
        return Err(AppError::new(
            "MongoDB row update requires at least one non-key field",
        ));
    }
    Ok(doc! { "$set": set_doc })
}

/// Build a MongoDB filter document for `DeleteRowInput`.
pub fn build_mongo_delete_filter(input: &DeleteRowInput) -> Result<Document, AppError> {
    let raw_pk = try_json_to_bson(&input.pk_value)?;
    let pk_bson = coerce_pk_bson(&input.pk_column, raw_pk);
    Ok(doc! { &input.pk_column: pk_bson })
}

/// Validate and prepare all updates, deletes, and inserts before any database write runs.
pub fn prepare_mongo_batch(input: &BatchEditInput) -> Result<PreparedMongoBatch, AppError> {
    let mut updates = Vec::with_capacity(input.updates.len());
    for u in &input.updates {
        let filter = build_mongo_update_filter(u)?;
        let update = build_mongo_update_doc(u)?;
        updates.push(PreparedMongoUpdate {
            pk_column: u.pk_column.clone(),
            pk_display: u.pk_value.to_string(),
            filter,
            update,
            has_expected: !u.expected.is_empty(),
        });
    }

    let mut deletes = Vec::with_capacity(input.deletes.len());
    for d in &input.deletes {
        let filter = build_mongo_delete_filter(d)?;
        deletes.push(PreparedMongoDelete { filter });
    }

    let mut inserts = Vec::with_capacity(input.inserts.len());
    for ins in &input.inserts {
        let doc = json_map_to_doc(&ins.values)?;
        inserts.push(doc);
    }

    Ok(PreparedMongoBatch {
        updates,
        deletes,
        inserts,
    })
}

/// Detect whether a MongoDB error indicates that the deployment does not support
/// multi-document transactions (e.g. a standalone `mongod` returning IllegalOperation code 20).
pub fn is_transactions_unsupported_error(err: &mongodb::error::Error) -> bool {
    if let mongodb::error::ErrorKind::Command(ref cmd_err) = *err.kind {
        if matches!(cmd_err.code, 20 | 263 | 303) {
            return true;
        }
    }
    let msg = err.to_string().to_ascii_lowercase();
    msg.contains("transaction numbers are only allowed on a replica set member or mongos")
        || msg.contains("transactions are not supported")
        || msg.contains("does not support transactions")
        || msg.contains("sessions are not supported")
        || msg.contains("cannot run in a transaction")
}

fn format_non_transactional_failure(
    cause: &str,
    applied_ops: usize,
    total_affected: u64,
) -> AppError {
    if applied_ops > 0 {
        AppError::new(format!(
            "{cause} Partial batch failure: {applied_ops} earlier operation(s) ({total_affected} affected document(s)) were already committed and could not be rolled back because this MongoDB deployment (standalone) does not support multi-document transactions."
        ))
    } else {
        AppError::new(format!(
            "{cause} (No writes were committed; note: this MongoDB deployment does not support multi-document transactions.)"
        ))
    }
}

async fn execute_without_transaction(
    collection: &Collection<Document>,
    prepared: &PreparedMongoBatch,
) -> Result<QueryResult, AppError> {
    // Pre-verify all optimistic locking expectations before mutating any document.
    for u in &prepared.updates {
        if u.has_expected {
            let count = collection.count_documents(u.filter.clone()).await?;
            if count != 1 {
                return Err(AppError::new(format!(
                    "Row {}={} changed since the preview; batch aborted before applying any writes (expected 1 matching document, found {count}). Note: this MongoDB deployment does not support multi-document transactions.",
                    u.pk_column, u.pk_display
                )));
            }
        }
    }

    let mut applied_ops = 0usize;
    let mut total_affected = 0u64;

    for u in &prepared.updates {
        let res = collection
            .update_one(u.filter.clone(), u.update.clone())
            .await
            .map_err(|e| {
                format_non_transactional_failure(&e.to_string(), applied_ops, total_affected)
            })?;
        if u.has_expected && res.matched_count != 1 {
            return Err(format_non_transactional_failure(
                &format!(
                    "Row {}={} changed concurrently during batch execution (expected 1 row, matched {}).",
                    u.pk_column, u.pk_display, res.matched_count
                ),
                applied_ops,
                total_affected,
            ));
        }
        applied_ops += 1;
        total_affected += if u.has_expected {
            res.matched_count
        } else {
            res.modified_count
        };
    }

    for d in &prepared.deletes {
        let res = collection.delete_one(d.filter.clone()).await.map_err(|e| {
            format_non_transactional_failure(&e.to_string(), applied_ops, total_affected)
        })?;
        applied_ops += 1;
        total_affected += res.deleted_count;
    }

    for ins in &prepared.inserts {
        collection.insert_one(ins.clone()).await.map_err(|e| {
            format_non_transactional_failure(&e.to_string(), applied_ops, total_affected)
        })?;
        applied_ops += 1;
        total_affected += 1;
    }

    Ok(QueryResult {
        columns: vec![],
        rows: vec![],
        rows_affected: Some(total_affected),
        execution_log: Some(vec![StatementLog {
            sql: "Warning: executed without a multi-document transaction because the MongoDB deployment (standalone) does not support transactions.".to_string(),
            rows_affected: Some(total_affected),
            rows_count: None,
            elapsed_ms: 0,
            status: "warning".to_string(),
            error: None,
        }]),
    })
}

/// Execute `BatchEditInput` against MongoDB.
///
/// Attempts to run all updates, deletes, and inserts inside a `ClientSession` multi-document
/// transaction so any optimistic-lock mismatch or write error rolls back all prior writes.
/// If the MongoDB topology is a standalone `mongod` that rejects multi-document transactions
/// on the first operation, falls back to pre-checked sequential execution with explicit
/// partial-failure reporting.
pub async fn execute_mongo_batch_edits(
    client: &Client,
    db_name: &str,
    collection_name: &str,
    input: BatchEditInput,
) -> Result<QueryResult, AppError> {
    let prepared = prepare_mongo_batch(&input)?;
    if prepared.is_empty() {
        return Ok(QueryResult {
            columns: vec![],
            rows: vec![],
            rows_affected: Some(0),
            execution_log: None,
        });
    }

    let collection = client
        .database(db_name)
        .collection::<Document>(collection_name);

    let mut session = match client.start_session().await {
        Ok(s) => s,
        Err(e) if is_transactions_unsupported_error(&e) => {
            return execute_without_transaction(&collection, &prepared).await;
        }
        Err(e) => return Err(AppError::from(e)),
    };

    if let Err(e) = session.start_transaction().await {
        if is_transactions_unsupported_error(&e) {
            return execute_without_transaction(&collection, &prepared).await;
        }
        return Err(AppError::from(e));
    }

    let mut first_op = true;
    let mut total_affected = 0u64;

    for u in &prepared.updates {
        match collection
            .update_one(u.filter.clone(), u.update.clone())
            .session(&mut session)
            .await
        {
            Ok(res) => {
                first_op = false;
                if u.has_expected && res.matched_count != 1 {
                    let _ = session.abort_transaction().await;
                    return Err(AppError::new(format!(
                        "Row {}={} changed since the preview; transaction rolled back (expected 1 row, matched {}).",
                        u.pk_column, u.pk_display, res.matched_count
                    )));
                }
                total_affected += if u.has_expected {
                    res.matched_count
                } else {
                    res.modified_count
                };
            }
            Err(e) => {
                let _ = session.abort_transaction().await;
                if first_op && is_transactions_unsupported_error(&e) {
                    return execute_without_transaction(&collection, &prepared).await;
                }
                return Err(AppError::from(e));
            }
        }
    }

    for d in &prepared.deletes {
        match collection
            .delete_one(d.filter.clone())
            .session(&mut session)
            .await
        {
            Ok(res) => {
                first_op = false;
                total_affected += res.deleted_count;
            }
            Err(e) => {
                let _ = session.abort_transaction().await;
                if first_op && is_transactions_unsupported_error(&e) {
                    return execute_without_transaction(&collection, &prepared).await;
                }
                return Err(AppError::from(e));
            }
        }
    }

    for ins in &prepared.inserts {
        match collection
            .insert_one(ins.clone())
            .session(&mut session)
            .await
        {
            Ok(_) => {
                first_op = false;
                total_affected += 1;
            }
            Err(e) => {
                let _ = session.abort_transaction().await;
                if first_op && is_transactions_unsupported_error(&e) {
                    return execute_without_transaction(&collection, &prepared).await;
                }
                return Err(AppError::from(e));
            }
        }
    }

    if let Err(e) = session.commit_transaction().await {
        let _ = session.abort_transaction().await;
        return Err(AppError::from(e));
    }

    Ok(QueryResult {
        columns: vec![],
        rows: vec![],
        rows_affected: Some(total_affected),
        execution_log: None,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use mongodb::bson::{oid::ObjectId, Bson, Decimal128};
    use serde_json::{json, Map};
    use std::str::FromStr;

    #[test]
    fn update_filter_includes_coerced_pk_and_null_safe_expected_predicates() {
        let mut values = Map::new();
        values.insert("status".into(), json!("shipped"));

        let mut expected = Map::new();
        expected.insert("status".into(), json!("pending"));
        expected.insert("deleted_at".into(), serde_json::Value::Null);
        expected.insert("amount".into(), json!({ "$numberDecimal": "49.95" }));

        let input = UpdateRowInput {
            table: "orders".into(),
            namespace: None,
            pk_column: "_id".into(),
            pk_value: json!("507f1f77bcf86cd799439011"),
            values,
            expected,
            ..Default::default()
        };

        let filter = build_mongo_update_filter(&input).unwrap();
        let expected_oid = ObjectId::parse_str("507f1f77bcf86cd799439011").unwrap();
        assert_eq!(filter.get("_id"), Some(&Bson::ObjectId(expected_oid)));
        assert_eq!(
            filter.get_document("status").unwrap(),
            &doc! { "$eq": "pending" }
        );
        assert_eq!(
            filter.get_document("deleted_at").unwrap(),
            &doc! { "$eq": Bson::Null }
        );
        assert_eq!(
            filter.get_document("amount").unwrap(),
            &doc! { "$eq": Bson::Decimal128(Decimal128::from_str("49.95").unwrap()) }
        );
    }

    #[test]
    fn update_filter_supports_extended_json_object_id_and_numeric_pk() {
        let mut values = Map::new();
        values.insert("name".into(), json!("Bob"));

        let oid_input = UpdateRowInput {
            table: "users".into(),
            namespace: None,
            pk_column: "_id".into(),
            pk_value: json!({ "$oid": "507f1f77bcf86cd799439011" }),
            values: values.clone(),
            expected: Map::new(),
            ..Default::default()
        };
        let oid_filter = build_mongo_update_filter(&oid_input).unwrap();
        assert!(matches!(oid_filter.get("_id"), Some(Bson::ObjectId(_))));

        let num_input = UpdateRowInput {
            table: "users".into(),
            namespace: None,
            pk_column: "_id".into(),
            pk_value: json!(1001),
            values,
            expected: Map::new(),
            ..Default::default()
        };
        let num_filter = build_mongo_update_filter(&num_input).unwrap();
        assert_eq!(num_filter.get("_id"), Some(&Bson::Int64(1001)));
    }

    #[test]
    fn non_transactional_failure_message_distinguishes_zero_vs_partial_commits() {
        let zero_err = format_non_transactional_failure("duplicate key", 0, 0);
        assert!(zero_err.0.contains("No writes were committed"));
        assert!(!zero_err.0.contains("Partial batch failure"));

        let partial_err = format_non_transactional_failure("duplicate key", 2, 2);
        assert!(partial_err
            .0
            .contains("Partial batch failure: 2 earlier operation(s)"));
        assert!(partial_err.0.contains("could not be rolled back"));
    }
}
