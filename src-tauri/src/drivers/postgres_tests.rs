#[tokio::test]
async fn batch_namespace_is_independent_of_the_selected_schema() {
    let driver = PostgresDriver {
        pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db")
            .unwrap_or_else(|e| panic!("lazy pool: {e}")),
        schema: std::sync::RwLock::new("other".into()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    assert_eq!(
        driver.resolve_batch_table("table.with.dot", Some("schema.with.dot")),
        ("schema.with.dot".to_string(), "table.with.dot")
    );
    driver.set_database("third").await.unwrap();
    assert_eq!(
        driver.resolve_batch_table("users", Some("original")),
        ("original".to_string(), "users")
    );
    assert_eq!(
        driver.resolve_batch_table("users", None),
        ("third".to_string(), "users")
    );
}

#[tokio::test]
async fn preview_reads_the_schema_that_apply_writes() {
    let driver = PostgresDriver {
        pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db")
            .unwrap_or_else(|e| panic!("lazy pool: {e}")),
        schema: std::sync::RwLock::new("sales".into()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    assert_eq!(driver.qualified_table_sql("users"), "\"sales\".\"users\"");
    assert_eq!(
        driver.qualified_table_sql("audit.users"),
        "\"audit\".\"users\""
    );
    assert_eq!(
        driver.qualified_table_sql("\"we\"\"ird\""),
        "\"sales\".\"we\"\"\"\"ird\""
    );
}

#[test]
fn expected_predicates_are_null_safe_numbered_and_quoted() {
    assert_eq!(expected_predicates(&[], 3), "");
    assert_eq!(
        expected_predicates(
            &[
                ("status", Some("text")),
                ("owner\"id", Some("uuid")),
                ("payload", Some("json")),
                ("meta", Some("jsonb")),
                ("doc", Some("xml")),
                ("coords", Some("point")),
            ],
            3
        ),
        " AND \"status\" IS NOT DISTINCT FROM $3 \
             AND \"owner\"\"id\" IS NOT DISTINCT FROM $4::uuid \
             AND \"payload\"::jsonb IS NOT DISTINCT FROM $5::jsonb \
             AND \"meta\" IS NOT DISTINCT FROM $6 \
             AND \"doc\"::text IS NOT DISTINCT FROM $7::text \
             AND \"coords\"::text IS NOT DISTINCT FROM $8::text"
    );
}

#[test]
fn build_batch_update_sql_casts_json_expected_column_to_jsonb() {
    let mut values = serde_json::Map::new();
    values.insert("payload".into(), serde_json::json!({"a": 2}));
    let mut expected = serde_json::Map::new();
    expected.insert("payload".into(), serde_json::json!({"a": 1}));

    let upd = crate::model::UpdateRowInput {
        table: "events".into(),
        namespace: Some("public".into()),
        pk_column: "id".into(),
        pk_value: serde_json::json!(1),
        values,
        expected,
        ..Default::default()
    };
    let col_types = HashMap::from([
        ("id".to_string(), "integer".to_string()),
        ("payload".to_string(), "json".to_string()),
    ]);

    let sql = build_batch_update_sql("\"public\".\"events\"", &upd, &col_types);
    assert_eq!(
            sql,
            "UPDATE \"public\".\"events\" SET \"payload\" = $1 WHERE \"id\" = $2 AND \"payload\"::jsonb IS NOT DISTINCT FROM $3::jsonb"
        );

    let composite_upd = crate::model::UpdateRowInput {
        table: "order_items".into(),
        namespace: Some("public".into()),
        pk_columns: vec!["order_id".into(), "item_id".into()],
        pk_values: vec![
            serde_json::json!("550e8400-e29b-41d4-a716-446655440000"),
            serde_json::json!(2),
        ],
        values: upd.values.clone(),
        expected: upd.expected.clone(),
        ..Default::default()
    };
    let composite_types = HashMap::from([
        ("order_id".to_string(), "uuid".to_string()),
        ("item_id".to_string(), "integer".to_string()),
        ("payload".to_string(), "json".to_string()),
    ]);
    let composite_sql = build_batch_update_sql(
        "\"public\".\"order_items\"",
        &composite_upd,
        &composite_types,
    );
    assert_eq!(
        composite_sql,
        "UPDATE \"public\".\"order_items\" SET \"payload\" = $1 WHERE \"order_id\" = $2::uuid AND \"item_id\" = $3 AND \"payload\"::jsonb IS NOT DISTINCT FROM $4::jsonb"
    );

    let mut query = sqlx::query(&sql);
    for (col, val) in &upd.values {
        query = bind_postgres_value_typed(query, val, col_types.get(col).map(String::as_str));
    }
    query = bind_postgres_value_typed(
        query,
        &upd.pk_value,
        col_types.get(&upd.pk_column).map(String::as_str),
    );
    for (col, val) in &upd.expected {
        query = bind_postgres_value_typed(query, val, col_types.get(col).map(String::as_str));
    }
}

use super::*;

#[test]
fn test_bind_postgres_value_typed_varchar_with_uuid_string() {
    let val = serde_json::json!("550e8400-e29b-41d4-a716-446655440000");
    let query = sqlx::query("SELECT $1");
    // Binding to a VARCHAR column must not panic and must succeed
    let _ = bind_postgres_value_typed(query, &val, Some("character varying"));
}

#[test]
fn test_bind_postgres_value_typed_uuid() {
    let val = serde_json::json!("550e8400-e29b-41d4-a716-446655440000");
    let query = sqlx::query("SELECT $1");
    let _ = bind_postgres_value_typed(query, &val, Some("uuid"));
}

#[test]
fn test_bind_postgres_value_typed_nulls() {
    let val = serde_json::Value::Null;
    for type_name in &[
        "uuid",
        "character varying",
        "integer",
        "boolean",
        "timestamp with time zone",
        "jsonb",
        "numeric",
        "date",
    ] {
        let query = sqlx::query("SELECT $1");
        let _ = bind_postgres_value_typed(query, &val, Some(type_name));
    }
}

#[test]
fn test_bind_postgres_value_typed_numbers_and_bools() {
    let num_val = serde_json::json!(42);
    let bool_val = serde_json::json!(true);
    let str_bool = serde_json::json!("true");
    let str_num = serde_json::json!("12345");

    let q1 = sqlx::query("SELECT $1");
    let _ = bind_postgres_value_typed(q1, &num_val, Some("integer"));

    let q2 = sqlx::query("SELECT $1");
    let _ = bind_postgres_value_typed(q2, &bool_val, Some("boolean"));

    let q3 = sqlx::query("SELECT $1");
    let _ = bind_postgres_value_typed(q3, &str_bool, Some("boolean"));

    let q4 = sqlx::query("SELECT $1");
    let _ = bind_postgres_value_typed(q4, &str_num, Some("bigint"));
}

#[tokio::test]
async fn interleaved_and_concurrent_namespace_resolution_preserves_special_schema_names() {
    let driver = std::sync::Arc::new(PostgresDriver {
        pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db")
            .unwrap_or_else(|e| panic!("lazy pool: {e}")),
        schema: std::sync::RwLock::new("public".into()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    });

    // Interleaved resolution between tabs in "sales", "schema.with.dot", and "we\"ird"
    assert_eq!(driver.effective_schema(Some("sales")), "sales");
    assert_eq!(
        driver.effective_schema(Some("schema.with.dot")),
        "schema.with.dot"
    );
    assert_eq!(driver.effective_schema(None), "public");

    // When explicit namespace is provided, dots inside the table name are NOT split as schema.table
    assert_eq!(
        driver.resolve_table_in("events.v2", Some("schema.with.dot")),
        ("schema.with.dot".to_string(), "events.v2")
    );
    assert_eq!(
        driver.qualified_table_sql_in("events.v2", Some("schema.with.dot")),
        "\"schema.with.dot\".\"events.v2\""
    );
    // Quoted schema.table passed by frontend qualifyTable with an explicit namespace preserves the schema
    assert_eq!(
        driver.resolve_table_in("\"schema.with.dot\".\"events.v2\"", Some("schema.with.dot")),
        ("schema.with.dot".to_string(), "events.v2")
    );
    // Search path SQL quotes special characters safely
    assert_eq!(
        PostgresDriver::search_path_set_sql("schema.with.dot"),
        Some("SET search_path TO \"schema.with.dot\", \"public\"".to_string())
    );
    assert_eq!(
        PostgresDriver::search_path_set_sql("we\"ird"),
        Some("SET search_path TO \"we\"\"ird\", \"public\"".to_string())
    );

    // Concurrent tasks resolving different namespaces while selected_schema changes
    let mut handles = Vec::new();
    for idx in 0..8 {
        let d = std::sync::Arc::clone(&driver);
        handles.push(tokio::spawn(async move {
            let ns = if idx % 2 == 0 {
                "schema.with.dot"
            } else {
                "tenant_b"
            };
            let (resolved_schema, resolved_table) = d.resolve_table_in("orders.daily", Some(ns));
            assert_eq!(resolved_schema, ns);
            assert_eq!(resolved_table, "orders.daily");
            let sql = d.qualified_table_sql_in("orders.daily", Some(ns));
            assert_eq!(sql, format!("\"{}\".\"orders.daily\"", ns));
        }));
    }
    driver.set_database("mutated_default").await.unwrap();
    for h in handles {
        h.await.unwrap();
    }
    assert_eq!(
        driver.current_namespace(),
        Some("mutated_default".to_string())
    );
}
