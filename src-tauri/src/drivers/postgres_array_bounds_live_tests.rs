//! End-to-end checks of array identity and bounds for less common element types.
use super::*;
use crate::model::{DeleteRowInput, UpdateRowInput};

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn domain_enum_and_json_arrays_preserve_nonstandard_bounds() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let schema = format!("ed_array_types_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        r#"CREATE SCHEMA "{schema}";
        CREATE DOMAIN "{schema}".int_list AS int[];
        CREATE DOMAIN "{schema}".positive AS int CHECK (VALUE > 0);
        CREATE DOMAIN "{schema}".document AS jsonb;
        CREATE TYPE "{schema}".mood AS ENUM ('one', 'two');
        CREATE TABLE "{schema}".t (id int PRIMARY KEY, d "{schema}".int_list, e "{schema}".mood[], j jsonb[], p "{schema}".positive[], docs "{schema}".document[]);
        INSERT INTO "{schema}".t VALUES (1, '[0:1]={{3,4}}', '[0:1]={{one,two}}',
            array_fill('{{"a":[1,"x"]}}'::jsonb, ARRAY[1], ARRAY[0]),
            array_fill(5::"{schema}".positive, ARRAY[1], ARRAY[0]),
            array_fill('[1,"x"]'::"{schema}".document, ARRAY[1], ARRAY[0]));
        CREATE TABLE "{schema}".keys (k "{schema}".positive[] PRIMARY KEY);
        INSERT INTO "{schema}".keys VALUES (array_fill(5::"{schema}".positive, ARRAY[1], ARRAY[0])), (ARRAY[5::"{schema}".positive]);
        CREATE TABLE "{schema}".nested (id int PRIMARY KEY, a "{schema}".int_list[]);
        INSERT INTO "{schema}".nested VALUES (1, ARRAY['[0:1]={{1,2}}'::"{schema}".int_list]);"#
    )).execute(&pool).await.unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let row = driver
        .run_query("SELECT d,e,j,p,docs FROM t WHERE id = 1")
        .await
        .unwrap()
        .rows
        .remove(0);
    for value in &row {
        assert!(
            value.as_str().is_some_and(|s| s.starts_with("[0:")),
            "{value}"
        );
    }
    driver
        .update_row(UpdateRowInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            pk_column: "id".into(),
            pk_value: json!(1),
            values: serde_json::Map::from_iter([
                ("d".into(), row[0].clone()),
                ("e".into(), row[1].clone()),
                ("j".into(), row[2].clone()),
                ("p".into(), row[3].clone()),
                ("docs".into(), row[4].clone()),
            ]),
            ..Default::default()
        })
        .await
        .unwrap();
    let (domain_bounds, enum_bounds, json_bounds, json_value): (String, String, String, Value) =
        sqlx::query_as(&format!(
        "SELECT array_dims(d), array_dims(e), array_dims(j), j[0] FROM \"{schema}\".t WHERE id = 1"
    ))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        (
            domain_bounds.as_str(),
            enum_bounds.as_str(),
            json_bounds.as_str()
        ),
        ("[0:1]", "[0:1]", "[0:0]")
    );
    assert_eq!(json_value, json!({"a":[1,"x"]}));
    let (number_bounds, document_bounds, number, document): (String, String, i32, Value) = sqlx::query_as(&format!(
        "SELECT array_dims(p), array_dims(docs), p[0]::int, docs[0]::jsonb FROM \"{schema}\".t WHERE id = 1"
    )).fetch_one(&pool).await.unwrap();
    assert_eq!(
        (number_bounds.as_str(), document_bounds.as_str(), number),
        ("[0:0]", "[0:0]", 5)
    );
    assert_eq!(document, json!([1, "x"]));
    let key = driver
        .run_query("SELECT k FROM keys WHERE array_lower(k, 1)=0")
        .await
        .unwrap()
        .rows
        .remove(0)
        .remove(0);
    driver
        .delete_row(DeleteRowInput {
            table: "keys".into(),
            namespace: Some(schema.clone()),
            pk_column: "k".into(),
            pk_value: key,
            ..Default::default()
        })
        .await
        .unwrap();
    let remaining: i32 =
        sqlx::query_scalar(&format!("SELECT array_lower(k, 1) FROM \"{schema}\".keys"))
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(remaining, 1);
    let nested = driver
        .run_query("SELECT a FROM nested WHERE id=1")
        .await
        .unwrap()
        .rows
        .remove(0)
        .remove(0);
    let update_nested = driver
        .update_row(UpdateRowInput {
            table: "nested".into(),
            namespace: Some(schema.clone()),
            pk_column: "id".into(),
            pk_value: json!(1),
            values: serde_json::Map::from_iter([("a".into(), nested)]),
            ..Default::default()
        })
        .await;
    assert!(matches!(update_nested, Err(ref err) if err.0.contains("nested PostgreSQL arrays")));
    let bounds: String = sqlx::query_scalar(&format!(
        "SELECT array_dims((a)[1]) FROM \"{schema}\".nested"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(bounds, "[0:1]");
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn custom_type_named_money_is_not_treated_as_builtin_money() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let schema = format!("ed_money_name_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; CREATE TYPE \"{schema}\".money AS ENUM ('paid','unpaid'); \
         CREATE TABLE \"{schema}\".t (id int PRIMARY KEY, status \"{schema}\".money); \
         INSERT INTO \"{schema}\".t VALUES (1, 'paid')"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    assert_eq!(
        driver.run_query("SELECT status FROM t").await.unwrap().rows[0][0],
        json!("paid")
    );
    driver
        .update_row(UpdateRowInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            pk_column: "id".into(),
            pk_value: json!(1),
            values: serde_json::Map::from_iter([("status".into(), json!("unpaid"))]),
            ..Default::default()
        })
        .await
        .unwrap();
    let stored: String = sqlx::query_scalar(&format!(
        "SELECT status::text FROM \"{schema}\".t WHERE id = 1"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, "unpaid");
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}
