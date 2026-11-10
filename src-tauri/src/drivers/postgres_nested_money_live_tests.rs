//! Regression tests for locale-dependent money inside structured PostgreSQL types.
use super::*;
use crate::drivers::export_stream::StreamChunk;
use crate::model::{BatchEditInput, InsertRowInput, UpdateRowInput};

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL and ja_JP.utf8"]
async fn nested_money_is_read_correctly_and_unsafe_writes_are_rejected() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::postgres::PgPoolOptions::new()
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("SET lc_monetary TO 'ja_JP.utf8'")
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect(&url)
        .await
        .unwrap();
    let schema = format!("ed_nested_money_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; \
         CREATE DOMAIN \"{schema}\".cash AS money; \
         CREATE TYPE \"{schema}\".price AS (amount \"{schema}\".cash, label text); \
         CREATE TABLE \"{schema}\".t (id int PRIMARY KEY, price \"{schema}\".price, note int); \
         INSERT INTO \"{schema}\".t VALUES (1, ROW(1250::money, 'old'), 0)"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let result = driver
        .run_query("SELECT price FROM t WHERE id = 1")
        .await
        .unwrap();
    assert_eq!(result.rows, vec![vec![json!(["1250", "old"])]]);
    let anonymous = driver
        .run_query("SELECT ROW(1250::money, 'old'::text), ROW(1, 'ok'::text)")
        .await
        .unwrap();
    assert_eq!(
        anonymous.rows,
        vec![vec![json!(["1250", "old"]), json!([1, "ok"])]]
    );

    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    driver
        .stream_table(Some(&schema), "t", 10, &tx)
        .await
        .unwrap();
    drop(tx);
    let mut exported = Vec::new();
    while let Some(chunk) = rx.recv().await {
        if let StreamChunk::Records(records) = chunk {
            exported.extend(records);
        }
    }
    let price = exported[0]
        .iter()
        .find(|(name, _)| name.as_ref() == "price")
        .unwrap();
    assert_eq!(price.1, json!(["1250", "old"]));

    let result = driver
        .update_row(UpdateRowInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            pk_column: "id".into(),
            pk_value: json!(1),
            values: serde_json::Map::from_iter([("price".into(), json!(["1250", "new"]))]),
            ..Default::default()
        })
        .await;
    let err = match result {
        Ok(_) => panic!("structured money write must be rejected"),
        Err(err) => err,
    };
    assert!(err.0.contains("money"), "{err}");
    driver
        .insert_row(InsertRowInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            values: serde_json::Map::from_iter([
                ("id".into(), json!(2)),
                ("price".into(), Value::Null),
            ]),
        })
        .await
        .unwrap();
    let unsafe_insert = InsertRowInput {
        table: "t".into(),
        namespace: Some(schema.clone()),
        values: serde_json::Map::from_iter([
            ("id".into(), json!(3)),
            ("price".into(), json!(["1250", "new"])),
        ]),
    };
    assert!(driver.insert_row(unsafe_insert).await.is_err());
    assert!(driver
        .bulk_insert_in(
            Some(&schema),
            "t",
            &["id".into(), "price".into()],
            vec![vec![json!(4), json!(["1250", "new"])]]
        )
        .await
        .is_err());
    let update = |values| UpdateRowInput {
        table: "t".into(),
        namespace: Some(schema.clone()),
        pk_column: "id".into(),
        pk_value: json!(1),
        values,
        ..Default::default()
    };
    let batch = driver
        .apply_batch_edits(BatchEditInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            updates: vec![
                update(serde_json::Map::from_iter([("note".into(), json!(9))])),
                update(serde_json::Map::from_iter([(
                    "price".into(),
                    json!(["1250", "new"]),
                )])),
            ],
            inserts: vec![],
            deletes: vec![],
        })
        .await;
    assert!(batch.is_err());
    let note: i32 = sqlx::query_scalar(&format!("SELECT note FROM \"{schema}\".t WHERE id = 1"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(note, 0);
    driver
        .update_row(update(serde_json::Map::from_iter([(
            "note".into(),
            json!(4),
        )])))
        .await
        .unwrap();
    let stored: (String, String) = sqlx::query_as(&format!(
        "SELECT (price).amount::numeric::text, (price).label FROM \"{schema}\".t WHERE id = 1"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, ("1250".into(), "old".into()));
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL and ja_JP.utf8"]
async fn deeply_nested_money_uses_the_session_scale() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::postgres::PgPoolOptions::new()
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("SET lc_monetary TO 'ja_JP.utf8'")
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect(&url)
        .await
        .unwrap();
    let schema = format!("ed_money_deep_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; \
         CREATE DOMAIN \"{schema}\".cash AS money; \
         CREATE TYPE \"{schema}\".price AS (amount money, label text); \
         CREATE TYPE \"{schema}\".span AS RANGE (subtype=money); \
         CREATE TYPE \"{schema}\".details AS (price \"{schema}\".price, amounts money[], span \"{schema}\".span); \
         CREATE TABLE \"{schema}\".t (id int, detail \"{schema}\".details, prices \"{schema}\".price[], amounts \"{schema}\".cash[]); \
         INSERT INTO \"{schema}\".t VALUES \
          (1, ROW(ROW(1250::money,'old')::\"{schema}\".price, ARRAY[7::money,12::money], \
             \"{schema}\".span(5::money,20::money,'[)')), \
             ARRAY[ROW(9::money,'a')::\"{schema}\".price, ROW(10::money,'b')::\"{schema}\".price], \
             '[0:1]={{7,12}}'::numeric[]::money[]::\"{schema}\".cash[])"
    )).execute(&pool).await.unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let result = driver
        .run_query("SELECT detail, prices, amounts FROM t")
        .await
        .unwrap();
    let expected = vec![
        json!([["1250", "old"], ["7", "12"], "[5,20)"]),
        json!([["9", "a"], ["10", "b"]]),
        json!("[0:1]={\"7\",\"12\"}"),
    ];
    assert_eq!(result.rows, vec![expected.clone()]);
    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    driver
        .stream_table(Some(&schema), "t", 10, &tx)
        .await
        .unwrap();
    drop(tx);
    let mut exported = Vec::new();
    while let Some(chunk) = rx.recv().await {
        if let StreamChunk::Records(records) = chunk {
            exported.extend(records);
        }
    }
    assert_eq!(exported[0][1].1, expected[0]);
    assert_eq!(exported[0][2].1, expected[1]);
    assert_eq!(exported[0][3].1, expected[2]);
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL and de_DE.utf8"]
async fn nested_money_with_decimal_locale_does_not_rescale_text() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::postgres::PgPoolOptions::new()
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("SET lc_monetary TO 'de_DE.utf8'")
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect(&url)
        .await
        .unwrap();
    let schema = format!("ed_money_de_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; CREATE TYPE \"{schema}\".price AS (amount money, label text); \
         CREATE TABLE \"{schema}\".t (id int PRIMARY KEY, price \"{schema}\".price); \
         INSERT INTO \"{schema}\".t VALUES (1, ROW(1234.57::numeric::money, '1.00'))"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let row = driver
        .run_query("SELECT price FROM t")
        .await
        .unwrap()
        .rows
        .remove(0);
    assert_eq!(row[0], json!(["1234.57", "1.00"]));
    let result = driver
        .update_row(UpdateRowInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            pk_column: "id".into(),
            pk_value: json!(1),
            values: serde_json::Map::from_iter([("price".into(), row[0].clone())]),
            ..Default::default()
        })
        .await;
    assert!(result.is_err());
    let stored: String = sqlx::query_scalar(&format!(
        "SELECT (price).amount::numeric::text FROM \"{schema}\".t WHERE id=1"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, "1234.57");
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL and ja_JP.utf8"]
async fn unsupported_money_multiranges_are_rejected_before_display_or_export() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let schema = format!("ed_multi_money_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; CREATE TYPE \"{schema}\".span AS RANGE (subtype=money); \
         CREATE TYPE \"{schema}\".envelope AS (spans \"{schema}\".span_multirange); \
         CREATE TYPE \"{schema}\".intspan AS RANGE (subtype=int4); \
         CREATE TABLE \"{schema}\".t (id int, spans \"{schema}\".span_multirange); \
         INSERT INTO \"{schema}\".t VALUES (1, multirange(\"{schema}\".span(1::money, 2::money, '[)')))"
    )).execute(&pool).await.unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let query = driver.run_query("SELECT spans FROM t").await;
    assert!(matches!(query, Err(ref err) if err.0.contains("multirange")));
    let nested = driver
        .run_query(&format!("SELECT ROW(spans)::\"{schema}\".envelope FROM t"))
        .await;
    assert!(matches!(nested, Err(ref err) if err.0.contains("multirange")));
    let non_money = driver
        .run_query(&format!(
            "SELECT multirange(\"{schema}\".intspan(1, 2, '[)'))"
        ))
        .await;
    assert!(non_money.is_ok());
    let (tx, _rx) = tokio::sync::mpsc::channel(4);
    let export = driver.stream_table(Some(&schema), "t", 10, &tx).await;
    assert!(matches!(export, Err(ref err) if err.0.contains("multirange")));
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}
