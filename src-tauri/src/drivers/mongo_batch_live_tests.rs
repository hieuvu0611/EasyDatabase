#![allow(clippy::unwrap_used, clippy::expect_used)]

use crate::drivers::Driver;
use crate::model::{BatchEditInput, InsertRowInput, ReplaceDocumentInput, UpdateRowInput};
use mongodb::bson::{doc, oid::ObjectId, Bson, Decimal128, Document};
use serde_json::{json, Map};
use std::str::FromStr;

#[tokio::test]
async fn live_mongo_bson_round_trip_and_replace_document_preserves_types() {
    let Some(uri) = std::env::var("TOOLSQL_TEST_MONGO_STANDALONE_URL")
        .ok()
        .or_else(|| std::env::var("TOOLSQL_TEST_MONGO_REPLSET_URL").ok())
    else {
        eprintln!("SKIP live_mongo_bson_round_trip_and_replace_document_preserves_types");
        return;
    };

    let (client, _) = crate::db::connect_mongo(&uri).await.expect("connect mongo");
    let db_name = "test_bson_roundtrip_db";
    let coll_name = "typed_docs";
    let coll = client.database(db_name).collection::<Document>(coll_name);
    let _ = coll.drop().await;

    let oid = ObjectId::parse_str("507f1f77bcf86cd799439011").unwrap();
    let ref_oid = ObjectId::parse_str("507f1f77bcf86cd799439022").unwrap();
    let dt = mongodb::bson::DateTime::parse_rfc3339_str("2026-07-09T18:00:00.123Z").unwrap();
    let dec = Decimal128::from_str("98765.43210987654321").unwrap();
    let big_long = crate::drivers::mongo_bson::MAX_JS_SAFE_INT + 99;
    let uuid_bytes = uuid::Uuid::parse_str("550e8400-e29b-41d4-a716-446655440000")
        .unwrap()
        .as_bytes()
        .to_vec();

    coll.insert_one(doc! {
        "_id": oid,
        "ref_id": ref_oid,
        "created_at": dt,
        "price": dec,
        "big_counter": big_long,
        "whole_double": 5.0_f64,
        "trace_uuid": mongodb::bson::Binary {
            subtype: mongodb::bson::spec::BinarySubtype::Uuid,
            bytes: uuid_bytes.clone(),
        },
        "raw_bin": mongodb::bson::Binary {
            subtype: mongodb::bson::spec::BinarySubtype::Generic,
            bytes: vec![1_u8, 2, 3, 255],
        },
        "matcher": mongodb::bson::Regex {
            pattern: "^ord_[0-9]+$".into(),
            options: "i".into(),
        },
        "ts": mongodb::bson::Timestamp { time: 1_700_000_000, increment: 3 },
        "status": "draft",
    })
    .await
    .expect("insert typed doc");

    let driver = crate::drivers::mongo::MongoDriver::new(client.clone(), db_name.to_string());
    let query_res = driver
        .query_collection(coll_name, "{}", None, None, None, true, 10, 0)
        .await
        .expect("query_collection");
    assert_eq!(query_res.rows.len(), 1);

    let mut edited_doc = Map::new();
    for (col_idx, col_name) in query_res.columns.iter().enumerate() {
        edited_doc.insert(col_name.clone(), query_res.rows[0][col_idx].clone());
    }
    edited_doc.insert("status".into(), json!("published"));

    let mut filter_map = Map::new();
    filter_map.insert("_id".into(), edited_doc.get("_id").cloned().unwrap());

    driver
        .replace_document(ReplaceDocumentInput {
            collection: coll_name.into(),
            namespace: Some(db_name.into()),
            filter: filter_map,
            replacement: edited_doc,
            upsert: Some(false),
        })
        .await
        .expect("replace_document");

    let stored = coll
        .find_one(doc! { "_id": oid })
        .await
        .expect("find_one")
        .expect("doc exists");
    assert_eq!(stored.get("_id"), Some(&Bson::ObjectId(oid)));
    assert_eq!(stored.get("ref_id"), Some(&Bson::ObjectId(ref_oid)));
    assert_eq!(stored.get("created_at"), Some(&Bson::DateTime(dt)));
    assert_eq!(stored.get("price"), Some(&Bson::Decimal128(dec)));
    assert_eq!(stored.get("big_counter"), Some(&Bson::Int64(big_long)));
    assert_eq!(stored.get("whole_double"), Some(&Bson::Double(5.0)));
    assert!(matches!(
        stored.get("trace_uuid"),
        Some(Bson::Binary(b)) if matches!(b.subtype, mongodb::bson::spec::BinarySubtype::Uuid) && b.bytes == uuid_bytes
    ));
    assert!(matches!(
        stored.get("raw_bin"),
        Some(Bson::Binary(b)) if b.bytes == vec![1_u8, 2, 3, 255]
    ));
    assert!(matches!(
        stored.get("matcher"),
        Some(Bson::RegularExpression(_))
    ));
    assert!(matches!(stored.get("ts"), Some(Bson::Timestamp(_))));
    assert_eq!(stored.get_str("status").unwrap(), "published");

    // Also test replacing a document whose stored `_id` is Int32(42) when JSON sends 42 (Int64)
    coll.insert_one(doc! { "_id": 42_i32, "name": "Before" })
        .await
        .expect("insert int32 _id");
    let mut int_filter = Map::new();
    int_filter.insert("_id".into(), json!(42));
    let mut int_replacement = Map::new();
    int_replacement.insert("_id".into(), json!(42));
    int_replacement.insert("name".into(), json!("After"));
    driver
        .replace_document(ReplaceDocumentInput {
            collection: coll_name.into(),
            namespace: Some(db_name.into()),
            filter: int_filter,
            replacement: int_replacement,
            upsert: Some(false),
        })
        .await
        .expect("replace int32 _id doc");
    let stored_int = coll
        .find_one(doc! { "_id": 42_i32 })
        .await
        .expect("find int32")
        .expect("int32 doc exists");
    assert_eq!(stored_int.get("_id"), Some(&Bson::Int32(42)));
    assert_eq!(stored_int.get_str("name").unwrap(), "After");

    let _ = client.database(db_name).drop().await;
}

#[tokio::test]
async fn live_mongo_standalone_optimistic_lock_and_partial_failure() {
    let Ok(uri) = std::env::var("TOOLSQL_TEST_MONGO_STANDALONE_URL") else {
        eprintln!("SKIP live_mongo_standalone_optimistic_lock_and_partial_failure");
        return;
    };

    let (client, _) = crate::db::connect_mongo(&uri)
        .await
        .expect("connect standalone");
    let db_name = "test_standalone_batch_db";
    let coll_name = "orders";
    let coll = client.database(db_name).collection::<Document>(coll_name);
    let _ = coll.drop().await;

    coll.insert_many(vec![
        doc! { "_id": 1_i64, "status": "pending" },
        doc! { "_id": 2_i64, "status": "pending" },
    ])
    .await
    .expect("seed standalone docs");

    let driver = crate::drivers::mongo::MongoDriver::new(client.clone(), db_name.to_string());

    // 1. Pre-flight optimistic lock failure aborts before applying any write
    let mut u1_vals = Map::new();
    u1_vals.insert("status".into(), json!("shipped"));
    let mut u1_exp = Map::new();
    u1_exp.insert("status".into(), json!("pending"));

    let mut u2_vals = Map::new();
    u2_vals.insert("status".into(), json!("shipped"));
    let mut u2_exp = Map::new();
    u2_exp.insert("status".into(), json!("stale_value"));

    let drift_err = driver
        .apply_batch_edits(BatchEditInput {
            table: coll_name.into(),
            namespace: Some(db_name.into()),
            updates: vec![
                UpdateRowInput {
                    table: coll_name.into(),
                    namespace: Some(db_name.into()),
                    pk_column: "_id".into(),
                    pk_value: json!(1),
                    values: u1_vals.clone(),
                    expected: u1_exp.clone(),
                    ..Default::default()
                },
                UpdateRowInput {
                    table: coll_name.into(),
                    namespace: Some(db_name.into()),
                    pk_column: "_id".into(),
                    pk_value: json!(2),
                    values: u2_vals,
                    expected: u2_exp,
                    ..Default::default()
                },
            ],
            inserts: vec![],
            deletes: vec![],
        })
        .await
        .err()
        .expect("expected drift failure");
    assert!(drift_err.0.contains("changed since the preview"));

    // Verify row 1 was NOT modified because pre-check caught row 2's drift first
    let row1 = coll.find_one(doc! { "_id": 1_i64 }).await.unwrap().unwrap();
    assert_eq!(row1.get_str("status").unwrap(), "pending");

    // 2. Mid-batch duplicate key failure on standalone reports partial failure explicitly
    let mut dup_insert = Map::new();
    dup_insert.insert("_id".into(), json!(1));
    dup_insert.insert("status".into(), json!("duplicate"));

    let partial_err = driver
        .apply_batch_edits(BatchEditInput {
            table: coll_name.into(),
            namespace: Some(db_name.into()),
            updates: vec![UpdateRowInput {
                table: coll_name.into(),
                namespace: Some(db_name.into()),
                pk_column: "_id".into(),
                pk_value: json!(1),
                values: u1_vals,
                expected: u1_exp,
                ..Default::default()
            }],
            inserts: vec![InsertRowInput {
                table: coll_name.into(),
                namespace: Some(db_name.into()),
                values: dup_insert,
            }],
            deletes: vec![],
        })
        .await
        .err()
        .expect("expected duplicate key partial failure");
    assert!(
        partial_err
            .0
            .contains("Partial batch failure: 1 earlier operation(s)"),
        "unexpected error: {}",
        partial_err.0
    );

    let _ = client.database(db_name).drop().await;
}

#[tokio::test]
async fn live_mongo_replset_transaction_rollback_and_change_set() {
    let Ok(uri) = std::env::var("TOOLSQL_TEST_MONGO_REPLSET_URL") else {
        eprintln!("SKIP live_mongo_replset_transaction_rollback_and_change_set");
        return;
    };

    let (client, _) = crate::db::connect_mongo(&uri)
        .await
        .expect("connect replset");
    let db_name = "test_replset_batch_db";
    let coll_name = "orders";
    let coll = client.database(db_name).collection::<Document>(coll_name);
    let _ = coll.drop().await;

    let oid1 = ObjectId::parse_str("507f1f77bcf86cd799439011").unwrap();
    let oid2 = ObjectId::parse_str("507f1f77bcf86cd799439022").unwrap();
    coll.insert_many(vec![
        doc! { "_id": oid1, "status": "pending", "total": Decimal128::from_str("10.50").unwrap() },
        doc! { "_id": oid2, "status": "pending", "total": Decimal128::from_str("20.00").unwrap() },
    ])
    .await
    .expect("seed replset docs");

    let driver = crate::drivers::mongo::MongoDriver::new(client.clone(), db_name.to_string());

    // 1. Mid-batch duplicate key insert rolls back earlier update inside transaction
    let mut u1_vals = Map::new();
    u1_vals.insert("status".into(), json!("shipped"));
    let mut u1_exp = Map::new();
    u1_exp.insert("status".into(), json!("pending"));

    let mut dup_insert = Map::new();
    dup_insert.insert("_id".into(), json!({ "$oid": oid1.to_hex() }));
    dup_insert.insert("status".into(), json!("dup"));

    let tx_err = driver
        .apply_batch_edits(BatchEditInput {
            table: coll_name.into(),
            namespace: Some(db_name.into()),
            updates: vec![UpdateRowInput {
                table: coll_name.into(),
                namespace: Some(db_name.into()),
                pk_column: "_id".into(),
                pk_value: json!({ "$oid": oid1.to_hex() }),
                values: u1_vals.clone(),
                expected: u1_exp.clone(),
                ..Default::default()
            }],
            inserts: vec![InsertRowInput {
                table: coll_name.into(),
                namespace: Some(db_name.into()),
                values: dup_insert,
            }],
            deletes: vec![],
        })
        .await
        .err()
        .expect("expected duplicate key error in transaction");
    assert!(!tx_err.0.contains("Partial batch failure"));

    // Verify oid1 was rolled back to "pending"
    let doc1 = coll.find_one(doc! { "_id": oid1 }).await.unwrap().unwrap();
    assert_eq!(doc1.get_str("status").unwrap(), "pending");

    // 2. Optimistic lock mismatch on second row rolls back first row's update in transaction
    let mut u2_vals = Map::new();
    u2_vals.insert("status".into(), json!("shipped"));
    let mut u2_exp = Map::new();
    u2_exp.insert("status".into(), json!("wrong_expected"));

    let lock_err = driver
        .apply_batch_edits(BatchEditInput {
            table: coll_name.into(),
            namespace: Some(db_name.into()),
            updates: vec![
                UpdateRowInput {
                    table: coll_name.into(),
                    namespace: Some(db_name.into()),
                    pk_column: "_id".into(),
                    pk_value: json!({ "$oid": oid1.to_hex() }),
                    values: u1_vals,
                    expected: u1_exp,
                    ..Default::default()
                },
                UpdateRowInput {
                    table: coll_name.into(),
                    namespace: Some(db_name.into()),
                    pk_column: "_id".into(),
                    pk_value: json!({ "$oid": oid2.to_hex() }),
                    values: u2_vals,
                    expected: u2_exp,
                    ..Default::default()
                },
            ],
            inserts: vec![],
            deletes: vec![],
        })
        .await
        .err()
        .expect("expected optimistic lock rollback");
    assert!(lock_err.0.contains("transaction rolled back"));

    let doc1_after = coll.find_one(doc! { "_id": oid1 }).await.unwrap().unwrap();
    assert_eq!(doc1_after.get_str("status").unwrap(), "pending");

    // 3. Preview + apply row changes succeeds atomically and verifies
    let req = crate::agent_actions::change_set::RowChangeRequest {
        table: coll_name.into(),
        namespace: Some(db_name.into()),
        pk_column: "_id".into(),
        changes: vec![
            crate::agent_actions::change_set::RowChange {
                pk_value: json!(oid1.to_hex()),
                values: json!({
                    "status": "delivered",
                    "total": { "$numberDecimal": "15.75" }
                })
                .as_object()
                .cloned()
                .unwrap(),
            },
            crate::agent_actions::change_set::RowChange {
                pk_value: json!({ "$oid": oid2.to_hex() }),
                values: json!({ "status": "delivered" })
                    .as_object()
                    .cloned()
                    .unwrap(),
            },
        ],
    };
    let preview_out = crate::agent_actions::change_set::preview(&driver, &req)
        .await
        .expect("preview change_set");
    assert_eq!(preview_out.rows.len(), 2);

    let stored = crate::agent_actions::change_set::StoredChangeSet {
        conn_id: "conn-mongo".into(),
        table: coll_name.into(),
        namespace: Some(db_name.into()),
        pk_column: "_id".into(),
        rows: preview_out.rows,
        created: std::time::Instant::now(),
    };
    let applied = crate::agent_actions::change_set::apply(&driver, &stored)
        .await
        .expect("apply change_set");
    assert_eq!(applied.rows_applied, 2);
    assert!(applied.verified);
    assert!(applied.mismatches.is_empty());

    let updated1 = coll.find_one(doc! { "_id": oid1 }).await.unwrap().unwrap();
    assert_eq!(updated1.get_str("status").unwrap(), "delivered");
    assert_eq!(
        updated1.get("total"),
        Some(&Bson::Decimal128(Decimal128::from_str("15.75").unwrap()))
    );

    let _ = client.database(db_name).drop().await;
}
