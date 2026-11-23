#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;

fn column(name: &str, type_sql: &str) -> DumpColumn {
    DumpColumn {
        name: name.into(),
        type_sql: type_sql.into(),
        not_null: false,
        default_expr: None,
        identity: String::new(),
        generated: String::new(),
    }
}

#[test]
fn text_literal_uses_escape_string_for_backslashes() {
    assert_eq!(text_literal(None), "NULL");
    assert_eq!(text_literal(Some("it's")), "'it''s'");
    assert_eq!(text_literal(Some("C:\\path\\")), "E'C:\\\\path\\\\'");
    assert_eq!(text_literal(Some("Nguyễn")), "'Nguyễn'");
}

#[test]
fn push_text_literal_matches_text_literal_for_special_chars() {
    for input in [
        None,
        Some(""),
        Some("it's"),
        Some("C:\\path\\'quoted'\\"),
        Some("Nguyễn\nline2"),
    ] {
        let mut buf = String::new();
        push_text_literal(&mut buf, input);
        assert_eq!(buf, text_literal(input));
    }
}

#[test]
fn should_flush_chunk_caps_by_rows_or_bytes() {
    assert!(!should_flush_chunk(10, 1024));
    assert!(should_flush_chunk(INSERT_CHUNK_ROWS, 1024));
    assert!(should_flush_chunk(1, INSERT_CHUNK_MAX_BYTES));
}

#[test]
fn nextval_integer_default_becomes_serial() {
    let col = DumpColumn {
        not_null: true,
        default_expr: Some("nextval('users_id_seq'::regclass)".into()),
        ..column("id", "integer")
    };
    assert_eq!(col.definition(), "\"id\" serial NOT NULL");
    assert!(col.has_sequence());
}

#[test]
fn identity_and_generated_columns_render_their_clause() {
    let identity = DumpColumn {
        not_null: true,
        identity: "a".into(),
        ..column("id", "bigint")
    };
    assert_eq!(
        identity.definition(),
        "\"id\" bigint GENERATED ALWAYS AS IDENTITY"
    );

    let generated = DumpColumn {
        generated: "s".into(),
        default_expr: Some("(a * 2)".into()),
        ..column("double_a", "integer")
    };
    assert_eq!(
        generated.definition(),
        "\"double_a\" integer GENERATED ALWAYS AS ((a * 2)) STORED"
    );
}

#[test]
fn table_renders_composite_primary_key_once_and_skips_generated_in_insert() {
    let table = DumpTable {
        name_sql: "\"pair\"".into(),
        columns: vec![
            column("a", "integer"),
            column("b", "text[]"),
            DumpColumn {
                generated: "s".into(),
                default_expr: Some("(a + 1)".into()),
                ..column("c", "integer")
            },
        ],
        primary_key: Some(("pair_pkey".into(), "PRIMARY KEY (a, b)".into())),
        constraints: vec![],
        indexes: vec![],
    };
    let create = table.create_statement();
    assert_eq!(create.matches("PRIMARY KEY").count(), 1);
    assert!(create.contains("\"b\" text[]"));
    assert_eq!(
        table.insert_prefix(),
        "INSERT INTO \"pair\" (\"a\", \"b\") VALUES\n  "
    );
}

/// End-to-end round trip against a live server. Run with:
/// `ED_TEST_PG_URL=postgres://... cargo test --lib pg_backup_round_trip -- --ignored`
#[tokio::test]
#[ignore = "needs a live PostgreSQL (ED_TEST_PG_URL)"]
async fn pg_backup_round_trip_into_other_schema() {
    use crate::commands::backup_import::parse_backup_statements;

    let url = std::env::var("ED_TEST_PG_URL").expect("ED_TEST_PG_URL");
    let pool = PgPool::connect(&url).await.unwrap();
    sqlx::raw_sql(
        r#"DROP SCHEMA IF EXISTS src CASCADE; DROP SCHEMA IF EXISTS dst CASCADE;
         CREATE SCHEMA src; CREATE SCHEMA dst;
         CREATE TYPE src.mood AS ENUM ('vui', 'buồn');
         CREATE TABLE src.users (id serial PRIMARY KEY, name varchar(50) NOT NULL UNIQUE,
             tags text[], m src.mood, data jsonb, raw bytea, price numeric(10,2) DEFAULT 0,
             name_len int GENERATED ALWAYS AS (length(name)) STORED);
         CREATE TABLE src.orders (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
             user_id int REFERENCES src.users(id), note text);
         CREATE INDEX orders_note_idx ON src.orders (note);
         CREATE TABLE src.pair (a int, b int, PRIMARY KEY (a, b));
         INSERT INTO src.users (name, tags, m, data, raw, price) VALUES
           ('Nguyễn Văn Á; ''x''', '{x,"y z"}', 'buồn', '{"k": "v"}', '\x0102', 12.5),
           ('C:\path\', NULL, NULL, NULL, NULL, NULL);
         INSERT INTO src.orders (user_id, note) VALUES (1, 'một'), (2, NULL);
         INSERT INTO src.pair VALUES (1, 2);"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    let dump = generate_dump(&pool, &["src".to_string()]).await.unwrap();
    let statements = parse_backup_statements(&dump);
    let outcome = execute_script(&pool, "dst", &statements, false, &|_| {}, None)
        .await
        .unwrap_or_else(|e| panic!("{e}\n---\n{dump}"));
    assert_eq!(outcome.error_count, 0);

    let snapshot = |schema: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (String,)>(&format!(
                "SELECT concat_ws('|', (SELECT string_agg(u::text, ',' ORDER BY id) FROM {schema}.users u), \
                 (SELECT string_agg(o::text, ',' ORDER BY id) FROM {schema}.orders o), \
                 (SELECT string_agg(p::text, ',') FROM {schema}.pair p))"
            ))
            .fetch_one(&pool)
            .await
            .unwrap()
            .0
        }
    };
    assert_eq!(snapshot("src").await, snapshot("dst").await);

    // Sequences continue after the restored ids; constraints and indexes exist.
    let (next_id,): (i32,) =
        sqlx::query_as("INSERT INTO dst.users (name) VALUES ('new') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(next_id, 3);
    let (objects,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM pg_indexes WHERE schemaname = 'dst' \
         AND indexname IN ('orders_note_idx', 'users_name_key')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(objects, 2);
    let fk_violation = sqlx::raw_sql("INSERT INTO dst.orders (user_id) VALUES (999)")
        .execute(&pool)
        .await;
    assert!(fk_violation.is_err());

    // A failing restore must leave existing tables untouched.
    let broken = vec![
        "DROP TABLE IF EXISTS \"pair\" CASCADE".to_string(),
        "CREATE TABLE \"pair\" (x nonexistent_type)".to_string(),
    ];
    assert!(execute_script(&pool, "dst", &broken, false, &|_| {}, None)
        .await
        .is_err());
    let (pairs,): (i64,) = sqlx::query_as("SELECT count(*) FROM dst.pair")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pairs, 1);

    // continue_on_error keeps going past a failure and reports it.
    let partial = vec![
        "INSERT INTO \"pair\" VALUES (5, 5)".to_string(),
        "INSERT INTO \"pair\" VALUES (1, 2)".to_string(),
        "INSERT INTO \"pair\" VALUES (6, 6)".to_string(),
    ];
    let outcome = execute_script(&pool, "dst", &partial, true, &|_| {}, None)
        .await
        .unwrap();
    assert_eq!(outcome.error_count, 1);
    let (pairs,): (i64,) = sqlx::query_as("SELECT count(*) FROM dst.pair")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pairs, 3);

    sqlx::raw_sql("DROP SCHEMA src CASCADE; DROP SCHEMA dst CASCADE")
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "needs a live PostgreSQL (ED_TEST_PG_URL)"]
async fn pg_backup_and_restore_ignore_short_pool_statement_timeout() {
    let url = std::env::var("ED_TEST_PG_URL").expect("ED_TEST_PG_URL");
    let setup_pool = PgPool::connect(&url).await.unwrap();
    let schema = format!("bk_timeout_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA {schema}; \
         CREATE TABLE {schema}.heavy (id int PRIMARY KEY, payload text); \
         INSERT INTO {schema}.heavy SELECT g, repeat('a', 1000) FROM generate_series(1, 5000) g;"
    ))
    .execute(&setup_pool)
    .await
    .unwrap();

    // Pool configured with a very short 100ms timeout.
    let short_pool = crate::db::connect_postgres(&url, 2, 5, Some(100))
        .await
        .unwrap();
    let dump = generate_dump(&short_pool, std::slice::from_ref(&schema))
        .await
        .expect("backup must lift statement_timeout");
    assert!(dump.contains("heavy"));

    let outcome = execute_script(
        &short_pool,
        &schema,
        &["SELECT pg_sleep(0.25)".to_string()],
        false,
        &|_| {},
        None,
    )
    .await
    .expect("restore must lift statement_timeout");
    assert_eq!(outcome.error_count, 0);

    sqlx::raw_sql(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&setup_pool)
        .await
        .unwrap();
}
