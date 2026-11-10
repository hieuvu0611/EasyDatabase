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
                ("status", Some("text"), None),
                ("owner\"id", Some("uuid"), None),
                ("payload", Some("json"), None),
                ("meta", Some("jsonb"), None),
                ("doc", Some("xml"), None),
                ("coords", Some("point"), None),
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

    let sql = build_batch_update_sql("\"public\".\"events\"", &upd, &col_types, &HashMap::new());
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
        &HashMap::new(),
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

#[test]
fn non_scalar_types_use_the_binary_decoder() {
    for name in [
        "TEXT[]",
        "INT4[]",
        "NUMERIC",
        "TIMESTAMP",
        "INTERVAL",
        "INET",
        "my_enum",
    ] {
        assert!(
            matches!(classify_pg_type(name), PgColumnType::Raw),
            "{name} must use the binary decoder"
        );
    }
}

#[tokio::test]
#[ignore = "requires QUERY_CANCEL_TEST_DATABASE_URL pointing to PostgreSQL"]
async fn postgres_decodes_every_common_type() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL")?;
    let pool = sqlx::PgPool::connect(&url).await?;
    let mut tx = pool.begin().await?;
    sqlx::query("CREATE TYPE zz_decode_mood AS ENUM ('happy', 'sad')")
        .execute(&mut *tx)
        .await?;
    let cases = [
        ("ARRAY[1, NULL, 3]::int4[]", json!([1, null, 3])),
        ("ARRAY[]::uuid[]", json!([])),
        ("NULL::bool[]", Value::Null),
        ("ARRAY[1.23, NULL]::numeric[]", json!(["1.23", null])),
        ("ARRAY['{\"x\":1}'::jsonb]", json!([{ "x": 1 }])),
        ("'{{1,2},{3,4}}'::int4[]", json!([[1, 2], [3, 4]])),
        ("1.23::numeric", json!("1.23")),
        ("'NaN'::numeric", json!("NaN")),
        ("12.5::money", json!("12.50")),
        ("'infinity'::timestamp", json!("infinity")),
        ("'-infinity'::timestamptz", json!("-infinity")),
        ("'infinity'::date", json!("infinity")),
        (
            "'2024-01-01 10:00:00.5'::timestamp",
            json!("2024-01-01 10:00:00.500"),
        ),
        ("'12:30+07'::timetz", json!("12:30:00+07")),
        ("'1 day 2 hours'::interval", json!("1 day 02:00:00")),
        ("'192.168.1.1/24'::inet", json!("192.168.1.1/24")),
        ("'\\xdeadbeef'::bytea", json!("\\xdeadbeef")),
        ("B'101'::bit(3)", json!("101")),
        ("'(1,2)'::point", json!("(1,2)")),
        ("'[1,5)'::int4range", json!("[1,5)")),
        ("'<a/>'::xml", json!("<a/>")),
        ("'a b'::tsvector", json!("'a' 'b'")),
        ("ROW(1, 'a')", json!([1, "a"])),
        ("'NaN'::float8", json!("NaN")),
        ("'happy'::zz_decode_mood", json!("happy")),
        ("ARRAY['sad'::zz_decode_mood]", json!(["sad"])),
    ];
    for (expr, expected) in cases {
        let row = sqlx::query(&format!("SELECT {expr}"))
            .fetch_one(&mut *tx)
            .await?;
        let ty = row.columns()[0].type_info().name().to_string();
        assert_eq!(
            decode_pg_cell(&row, 0, classify_pg_type(&ty)),
            expected,
            "{expr}"
        );
    }
    tx.rollback().await?;
    Ok(())
}

fn write_type(cast: &str, category: &str, base: &str) -> super::postgres_write_types::PgWriteType {
    super::postgres_write_types::PgWriteType {
        cast: cast.into(),
        category: category.into(),
        base_name: base.into(),
        money_kind: None,
        nested_money: false,
        nested_array: false,
        array_identity_safe: false,
    }
}

#[test]
fn write_params_cast_through_text_to_the_exact_type() {
    let interval = write_type("pg_catalog.\"interval\"", "T", "interval");
    assert_eq!(
        write_param(3, "interval", Some(&interval)),
        "$3::text::pg_catalog.\"interval\""
    );
    assert_eq!(write_param(1, "uuid", None), "$1::uuid");
    assert_eq!(write_param(1, "text", None), "$1");
}

#[test]
fn displayed_json_converts_back_to_postgres_literals() {
    use super::postgres_write_types::structured_literal;
    let arr = write_type("pg_catalog._text", "A", "_text");
    assert_eq!(
        structured_literal(
            &json!(["a,b", "say \"hi\"", "back\\slash", null, [1]]),
            &arr
        ),
        Some(r#"{"a,b","say \"hi\"","back\\slash",NULL,{"1"}}"#.to_string())
    );
    assert_eq!(
        structured_literal(&json!("[[1,2],[3,null]]"), &arr),
        Some(r#"{{"1","2"},{"3",NULL}}"#.to_string())
    );
    assert_eq!(
        structured_literal(&json!("{a,b}"), &arr),
        None,
        "PostgreSQL syntax passes through"
    );
    let pair = write_type("public.pair", "C", "pair");
    assert_eq!(
        structured_literal(&json!([1, null, "x"]), &pair),
        Some(r#"("1",,"x")"#.to_string())
    );
    let hstore = write_type("public.hstore", "U", "hstore");
    assert_eq!(
        structured_literal(&json!({"a": "1", "b": null}), &hstore),
        Some(r#""a"=>"1", "b"=>NULL"#.to_string())
    );
    let interval = write_type("pg_catalog.\"interval\"", "T", "interval");
    assert_eq!(structured_literal(&json!("1 day"), &interval), None);
}

#[test]
fn batch_update_uses_exact_casts_for_set_pk_and_expected() {
    let upd = crate::model::UpdateRowInput {
        table: "t".into(),
        pk_column: "ip".into(),
        pk_value: json!("::1"),
        values: serde_json::Map::from_iter([("span".to_string(), json!("1 day"))]),
        expected: serde_json::Map::from_iter([("span".to_string(), json!("2 days"))]),
        ..Default::default()
    };
    let info = HashMap::from([
        ("ip".to_string(), "inet".to_string()),
        ("span".to_string(), "interval".to_string()),
    ]);
    let casts = HashMap::from([
        ("ip".to_string(), write_type("pg_catalog.inet", "I", "inet")),
        (
            "span".to_string(),
            write_type("pg_catalog.\"interval\"", "T", "interval"),
        ),
    ]);
    assert_eq!(
        build_batch_update_sql("\"s\".\"t\"", &upd, &info, &casts),
        "UPDATE \"s\".\"t\" SET \"span\" = $1::text::pg_catalog.\"interval\" \
         WHERE \"ip\" = $2::text::pg_catalog.inet \
         AND \"span\" IS NOT DISTINCT FROM $3::text::pg_catalog.\"interval\""
    );
}
