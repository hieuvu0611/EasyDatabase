//! End-to-end SQL export and compare/sync tests against a disposable PostgreSQL.
use super::*;
use crate::compare::data::{compare_table_data, generate_data_dml};
use crate::export::job::{run_export, ExportRequest};
use crate::export::{ExportFormat, ExportOptions};
use crate::model::DataSyncOptions;
use std::sync::atomic::AtomicBool;

fn driver(pool: &sqlx::PgPool, schema: &str) -> PostgresDriver {
    PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.to_string()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    }
}

async fn setup() -> (sqlx::PgPool, String, String) {
    let url = std::env::var("ED_TRANSFER_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let suffix = uuid::Uuid::new_v4().simple();
    let src = format!("ed_src_{suffix}");
    let dst = format!("ed_dst_{suffix}");
    let sql = format!(
        r#"CREATE EXTENSION IF NOT EXISTS hstore;
        CREATE SCHEMA "{src}"; CREATE SCHEMA "{dst}";
        CREATE TYPE "{src}".pair AS (n int, t text);
        CREATE TYPE "{src}".mood AS ENUM ('ok', 'quote''d');
        CREATE TABLE "{src}".items (
          id int PRIMARY KEY, numbers int[], matrix int[], j jsonb, js jsonb[],
          pair "{src}".pair, attrs hstore, mood "{src}".mood,
          note text, precise numeric, raw bytea, span interval, bits bit(3), price money, monies money[]);
        CREATE TABLE "{dst}".items (LIKE "{src}".items INCLUDING ALL);
        INSERT INTO "{src}".items VALUES
          (1, '[0:2]={{1,2,3}}', '{{{{1,2}},{{3,4}}}}', '[1,2]'::jsonb,
           ARRAY['[1,2]'::jsonb, '"hi"'::jsonb, 'null'::jsonb, NULL],
           ROW(1, 'a, "b"'), 'x=>"a,b", y=>NULL', 'quote''d',
           E'O''Brien\\folder', 12345678901234567890.123456789, '\xdeadbeef',
           '1 day 02:03:04', B'101', 12.50::money, ARRAY[12.50::money, NULL]),
          (2, '{{7,8}}', '{{{{5,6}},{{7,8}}}}', '{{"a":1}}', ARRAY['{{"x":1}}'::jsonb],
           ROW(2, 'next'), 'a=>b', 'ok', 'second', 0.00001, '\x00', '2 hours', B'111', 5::money, ARRAY[5::money]);
        INSERT INTO "{dst}".items (id, note) VALUES (1, 'old'), (3, 'delete');"#
    );
    sqlx::raw_sql(&sql).execute(&pool).await.unwrap();
    (pool, src, dst)
}

async fn assert_same(pool: &sqlx::PgPool, src: &str, dst: &str) {
    let sql = format!(
        r#"SELECT NOT EXISTS (
          SELECT 1 FROM "{src}".items s FULL JOIN "{dst}".items t USING (id)
          WHERE to_jsonb(s) IS DISTINCT FROM to_jsonb(t)
             OR array_dims(s.numbers) IS DISTINCT FROM array_dims(t.numbers))"#
    );
    assert!(sqlx::query_scalar::<_, bool>(&sql)
        .fetch_one(pool)
        .await
        .unwrap());
}

async fn cleanup(pool: &sqlx::PgPool, src: &str, dst: &str) {
    sqlx::raw_sql(&format!(
        "DROP SCHEMA \"{dst}\" CASCADE; DROP SCHEMA \"{src}\" CASCADE"
    ))
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn export_sql_round_trips_complex_values() {
    let (pool, src, dst) = setup().await;
    sqlx::query(&format!("TRUNCATE \"{dst}\".items"))
        .execute(&pool)
        .await
        .unwrap();
    let path = std::env::temp_dir().join(format!("ed-transfer-{}.sql", uuid::Uuid::new_v4()));
    run_export(
        Arc::new(driver(&pool, &src)),
        ExportRequest {
            namespace: Some(src.clone()),
            tables: vec!["items".into()],
            options: ExportOptions {
                format: ExportFormat::Sql,
                delimiter: ',',
                include_header: true,
                utf8_bom: false,
            },
            output_path: path.clone(),
        },
        Arc::new(AtomicBool::new(false)),
        Arc::new(|_| {}),
    )
    .await
    .unwrap();
    let script = std::fs::read_to_string(&path).unwrap();
    std::fs::remove_file(path).unwrap();
    driver(&pool, &dst)
        .execute_script(&split_sql_statements(&script), false, &|_| {})
        .await
        .unwrap_or_else(|e| panic!("{e}\n{script}"));
    assert_same(&pool, &src, &dst).await;
    cleanup(&pool, &src, &dst).await;
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn compare_sync_round_trips_complex_values() {
    let (pool, src, dst) = setup().await;
    let source = driver(&pool, &src)
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let target = driver(&pool, &dst)
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let diff = compare_table_data("items", &["id".into()], source, target, false).unwrap();
    assert_eq!(
        (diff.inserts.len(), diff.updates.len(), diff.deletes.len()),
        (1, 1, 1)
    );
    let wire = serde_json::to_string(&diff).unwrap();
    let diff = serde_json::from_str(&wire).unwrap();
    let script = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
    driver(&pool, &dst)
        .execute_script(&split_sql_statements(&script), false, &|_| {})
        .await
        .unwrap_or_else(|e| panic!("{e}\n{script}"));
    assert_same(&pool, &src, &dst).await;
    cleanup(&pool, &src, &dst).await;
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn compare_sync_preserves_array_primary_keys_and_session_settings() {
    let (pool, src, dst) = setup().await;
    sqlx::raw_sql(&format!(
        r#"CREATE TABLE "{src}".keys (id int[] PRIMARY KEY, "strange""name" text, happened timestamptz);
        CREATE TABLE "{dst}".keys (LIKE "{src}".keys INCLUDING ALL);
        INSERT INTO "{src}".keys VALUES ('[0:1]={{4,5}}', E'new''s\\path', '2024-01-02 13:04:05+07'), ('{{8}}', 'insert', '2024-01-02 00:00+00'), ('{{10}}', 'same', '2024-01-02 00:00+00');
        INSERT INTO "{dst}".keys VALUES ('[0:1]={{4,5}}', 'old', '2024-01-01 00:00+00'), ('{{9}}', 'delete', NULL), ('{{10}}', 'same', '2024-01-02 00:00+00');"#
    )).execute(&pool).await.unwrap();
    let url = std::env::var("ED_TRANSFER_TEST_PG_URL").unwrap();
    let source_pool = sqlx::postgres::PgPoolOptions::new()
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("SET TimeZone = 'Asia/Ho_Chi_Minh'")
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect(&url)
        .await
        .unwrap();
    let source = driver(&source_pool, &src)
        .fetch_table_for_compare("keys", &["id".into()], 100)
        .await
        .unwrap();
    let target = driver(&pool, &dst)
        .fetch_table_for_compare("keys", &["id".into()], 100)
        .await
        .unwrap();
    let diff = compare_table_data("keys", &["id".into()], source, target, false).unwrap();
    assert_eq!(
        (diff.inserts.len(), diff.updates.len(), diff.deletes.len()),
        (1, 1, 1)
    );
    let script = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
    let mut conn = pool.acquire().await.unwrap();
    sqlx::query(&format!("SET search_path TO \"{dst}\", public"))
        .execute(&mut *conn)
        .await
        .unwrap();
    sqlx::raw_sql(&script)
        .execute(&mut *conn)
        .await
        .unwrap_or_else(|e| panic!("{e}\n{script}"));
    drop(conn);
    let equal = sqlx::query_scalar::<_, bool>(&format!(
        r#"SELECT NOT EXISTS (SELECT 1 FROM "{src}".keys s FULL JOIN "{dst}".keys t USING (id)
        WHERE to_jsonb(s) IS DISTINCT FROM to_jsonb(t) OR array_dims(s.id) IS DISTINCT FROM array_dims(t.id))"#
    )).fetch_one(&pool).await.unwrap();
    assert!(equal);
    cleanup(&pool, &src, &dst).await;
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL and installed ja_JP.utf8/vi_VN.utf8 locales"]
async fn postgres_money_zero_fraction_locales_round_trip() {
    let url = std::env::var("ED_TRANSFER_TEST_PG_URL").unwrap();
    for locale in ["ja_JP.utf8", "vi_VN.utf8"] {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .after_connect(move |conn, _| {
                Box::pin(async move {
                    sqlx::query(&format!("SET lc_monetary TO '{locale}'"))
                        .execute(conn)
                        .await?;
                    Ok(())
                })
            })
            .connect(&url)
            .await
            .unwrap();
        let default_driver = driver(&pool, "public");
        let result = default_driver
            .run_query("SELECT 1250::money AS m, ARRAY[1250::money] AS arr")
            .await
            .unwrap();
        assert_eq!(
            result.rows,
            vec![vec![json!("1250"), json!(["1250"])]],
            "{locale}"
        );
        let schema = format!("ed_money_{}", uuid::Uuid::new_v4().simple());
        sqlx::raw_sql(&format!(
            "CREATE SCHEMA \"{schema}\"; CREATE TABLE \"{schema}\".money_values (id int PRIMARY KEY, amount money, amounts money[])"
        ))
        .execute(&pool)
        .await
        .unwrap();
        let money_driver = driver(&pool, &schema);
        money_driver
            .insert_row(crate::model::InsertRowInput {
                table: "money_values".into(),
                namespace: Some(schema.clone()),
                values: serde_json::Map::from_iter([
                    ("id".into(), json!(1)),
                    ("amount".into(), json!("1250")),
                    ("amounts".into(), json!(["1250"])),
                ]),
            })
            .await
            .unwrap();
        let result = money_driver
            .run_query("SELECT amount, amounts FROM money_values WHERE id = 1")
            .await
            .unwrap();
        assert_eq!(result.rows, vec![vec![json!("1250"), json!(["1250"])]]);
        sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
    }
}

async fn locale_pool(locale: &'static str) -> sqlx::PgPool {
    let url = std::env::var("ED_TRANSFER_TEST_PG_URL").unwrap();
    sqlx::postgres::PgPoolOptions::new()
        .after_connect(move |conn, _| {
            Box::pin(async move {
                sqlx::query(&format!("SET lc_monetary TO '{locale}'"))
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect(&url)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL and installed de_DE.utf8/ja_JP.utf8 locales"]
async fn money_edits_preserve_values_or_reject_rounding() {
    for (locale, value, succeeds) in [
        ("de_DE.utf8", "1234.57", true),
        ("ja_JP.utf8", "1.5", false),
    ] {
        let pool = locale_pool(locale).await;
        let schema = format!("ed_review_{}", uuid::Uuid::new_v4().simple());
        sqlx::raw_sql(&format!("CREATE SCHEMA \"{schema}\"; CREATE DOMAIN \"{schema}\".cash AS money; CREATE TABLE \"{schema}\".t (id int PRIMARY KEY, amount \"{schema}\".cash, amounts money[])")).execute(&pool).await.unwrap();
        let driver = driver(&pool, &schema);
        let result = driver
            .insert_row(crate::model::InsertRowInput {
                table: "t".into(),
                namespace: Some(schema.clone()),
                values: serde_json::Map::from_iter([
                    ("id".into(), json!(1)),
                    ("amount".into(), json!(value)),
                    ("amounts".into(), json!([value])),
                ]),
            })
            .await;
        assert_eq!(result.is_ok(), succeeds, "{locale}: {:?}", result.err());
        if succeeds {
            let stored: (String, String) = sqlx::query_as(&format!("SELECT amount::money::numeric::text, amounts::numeric[]::text FROM \"{schema}\".t WHERE id = 1")).fetch_one(&pool).await.unwrap();
            assert_eq!(stored, ("1234.57".into(), "{1234.57}".into()));
        }
        sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
    }
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL and ja_JP.utf8 locale"]
async fn money_export_and_sync_across_different_locales() {
    let source_pool = locale_pool("ja_JP.utf8").await;
    let target_pool = locale_pool("C").await;
    let suffix = uuid::Uuid::new_v4().simple();
    let src = format!("ed_money_src_{suffix}");
    let dst = format!("ed_money_dst_{suffix}");
    sqlx::raw_sql(&format!(r#"
        CREATE SCHEMA "{src}"; CREATE SCHEMA "{dst}";
        CREATE DOMAIN "{src}".money_domain AS money;
        CREATE TABLE "{src}".prices (id money PRIMARY KEY, amount "{src}".money_domain, amounts "{src}".money_domain[]);
        CREATE TABLE "{dst}".prices (LIKE "{src}".prices INCLUDING ALL);
        INSERT INTO "{src}".prices VALUES (1250::money, 50::money, '[0:2]={{1,2,NULL}}'::numeric[]::money[]), (2::money, (-7)::money, '{{{{-7,0}},{{3,NULL}}}}'::numeric[]::money[]);
    "#)).execute(&source_pool).await.unwrap();
    sqlx::raw_sql(&format!(r#"
        INSERT INTO "{dst}".prices VALUES (1250::money, 40::money, '[0:2]={{1,2,NULL}}'::numeric[]::money[]), (3::money, 0::money, ARRAY[0::money]);
    "#)).execute(&target_pool).await.unwrap();
    let source_driver = driver(&source_pool, &src);
    let target_driver = driver(&target_pool, &dst);
    let source = source_driver
        .fetch_table_for_compare("prices", &["id".into()], 100)
        .await
        .unwrap();
    let target = target_driver
        .fetch_table_for_compare("prices", &["id".into()], 100)
        .await
        .unwrap();
    let diff = compare_table_data("prices", &["id".into()], source, target, false).unwrap();
    assert_eq!(
        (diff.inserts.len(), diff.updates.len(), diff.deletes.len()),
        (1, 1, 1)
    );
    assert!(
        !diff.updates[0].changed_columns.contains_key("amounts"),
        "money arrays with the same values must compare equal across locales"
    );
    let diff = serde_json::from_str(&serde_json::to_string(&diff).unwrap()).unwrap();
    let script = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
    target_driver
        .execute_script(&split_sql_statements(&script), false, &|_| {})
        .await
        .unwrap_or_else(|e| panic!("{e}\n{script}"));
    let target_values: Vec<(String, String, String)> = sqlx::query_as(&format!(
        "SELECT id::numeric::text, amount::numeric::text, amounts::numeric[]::text FROM \"{dst}\".prices ORDER BY id::numeric"
    )).fetch_all(&target_pool).await.unwrap();
    assert_eq!(
        target_values,
        vec![
            (
                "2.00".into(),
                "-7.00".into(),
                "{{-7.00,0.00},{3.00,NULL}}".into()
            ),
            (
                "1250.00".into(),
                "50.00".into(),
                "[0:2]={1.00,2.00,NULL}".into()
            )
        ]
    );
    let path = std::env::temp_dir().join(format!("ed-money-{}.sql", uuid::Uuid::new_v4()));
    run_export(
        Arc::new(driver(&source_pool, &src)),
        ExportRequest {
            namespace: Some(src.clone()),
            tables: vec!["prices".into()],
            options: ExportOptions {
                format: ExportFormat::Sql,
                delimiter: ',',
                include_header: true,
                utf8_bom: false,
            },
            output_path: path.clone(),
        },
        Arc::new(AtomicBool::new(false)),
        Arc::new(|_| {}),
    )
    .await
    .unwrap();
    let sql = std::fs::read_to_string(&path).unwrap();
    std::fs::remove_file(path).unwrap();
    sqlx::query(&format!("TRUNCATE \"{dst}\".prices"))
        .execute(&target_pool)
        .await
        .unwrap();
    target_driver
        .execute_script(&split_sql_statements(&sql), false, &|_| {})
        .await
        .unwrap_or_else(|e| panic!("{e}\n{sql}"));
    let copied: Vec<(String, String, String)> = sqlx::query_as(&format!(
        "SELECT id::numeric::text, amount::numeric::text, amounts::numeric[]::text FROM \"{dst}\".prices ORDER BY id::numeric"
    )).fetch_all(&target_pool).await.unwrap();
    assert_eq!(copied, target_values);
    cleanup(&source_pool, &src, &dst).await;
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL and ja_JP.utf8 locale"]
async fn money_sync_rejects_precision_loss_and_rolls_back() {
    let source_pool = locale_pool("C").await;
    let target_pool = locale_pool("ja_JP.utf8").await;
    let suffix = uuid::Uuid::new_v4().simple();
    let src = format!("ed_money_src_{suffix}");
    let dst = format!("ed_money_dst_{suffix}");
    sqlx::raw_sql(&format!(r#"CREATE SCHEMA "{src}"; CREATE SCHEMA "{dst}";
        CREATE TABLE "{src}".prices (id int PRIMARY KEY, amount money, amounts money[]);
        CREATE TABLE "{dst}".prices (LIKE "{src}".prices INCLUDING ALL);
        INSERT INTO "{src}".prices VALUES (1, 12::money, ARRAY[1::money]), (2, 12.34::money, ARRAY[1::money]);
    "#)).execute(&source_pool).await.unwrap();
    let source_driver = driver(&source_pool, &src);
    let target_driver = driver(&target_pool, &dst);
    let source = source_driver
        .fetch_table_for_compare("prices", &["id".into()], 100)
        .await
        .unwrap();
    let target = target_driver
        .fetch_table_for_compare("prices", &["id".into()], 100)
        .await
        .unwrap();
    let diff = compare_table_data("prices", &["id".into()], source, target, false).unwrap();
    let script = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
    let result = target_driver
        .execute_script(&split_sql_statements(&script), false, &|_| {})
        .await;
    let err = match result {
        Err(err) => err,
        Ok(_) => panic!("unrepresentable money must not be rounded silently"),
    };
    assert!(err.0.contains("Money value cannot be represented"), "{err}");
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM \"{dst}\".prices"))
        .fetch_one(&target_pool)
        .await
        .unwrap();
    assert_eq!(count, 0, "the whole sync must roll back");
    sqlx::query(&format!(
        "UPDATE \"{src}\".prices SET amount = 12::money, amounts = ARRAY[1.23::money] WHERE id = 2"
    ))
    .execute(&source_pool)
    .await
    .unwrap();
    let source = source_driver
        .fetch_table_for_compare("prices", &["id".into()], 100)
        .await
        .unwrap();
    let target = target_driver
        .fetch_table_for_compare("prices", &["id".into()], 100)
        .await
        .unwrap();
    let diff = compare_table_data("prices", &["id".into()], source, target, false).unwrap();
    let script = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
    let result = target_driver
        .execute_script(&split_sql_statements(&script), false, &|_| {})
        .await;
    assert!(
        result.is_err(),
        "fractional money array elements must not be rounded silently"
    );
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM \"{dst}\".prices"))
        .fetch_one(&target_pool)
        .await
        .unwrap();
    assert_eq!(
        count, 0,
        "a failed array conversion must roll back the sync"
    );
    let path = std::env::temp_dir().join(format!("ed-money-reject-{}.sql", uuid::Uuid::new_v4()));
    run_export(
        Arc::new(driver(&source_pool, &src)),
        ExportRequest {
            namespace: Some(src.clone()),
            tables: vec!["prices".into()],
            options: ExportOptions {
                format: ExportFormat::Sql,
                delimiter: ',',
                include_header: true,
                utf8_bom: false,
            },
            output_path: path.clone(),
        },
        Arc::new(AtomicBool::new(false)),
        Arc::new(|_| {}),
    )
    .await
    .unwrap();
    let exported = std::fs::read_to_string(&path).unwrap();
    std::fs::remove_file(path).unwrap();
    let result = target_driver
        .execute_script(&split_sql_statements(&exported), false, &|_| {})
        .await;
    assert!(
        result.is_err(),
        "SQL export must also reject loss of money precision"
    );
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM \"{dst}\".prices"))
        .fetch_one(&target_pool)
        .await
        .unwrap();
    assert_eq!(count, 0, "failed SQL import must roll back");
    cleanup(&source_pool, &src, &dst).await;
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL and vi_VN.utf8 locale"]
async fn money_sync_from_fractional_to_zero_scale_preserves_integers() {
    let source_pool = locale_pool("C").await;
    let target_pool = locale_pool("vi_VN.utf8").await;
    let suffix = uuid::Uuid::new_v4().simple();
    let src = format!("ed_money_src_{suffix}");
    let dst = format!("ed_money_dst_{suffix}");
    sqlx::raw_sql(&format!(
        r#"CREATE SCHEMA "{src}"; CREATE SCHEMA "{dst}";
        CREATE TABLE "{src}".prices (id int PRIMARY KEY, amount money, amounts money[]);
        CREATE TABLE "{dst}".prices (LIKE "{src}".prices INCLUDING ALL);
        INSERT INTO "{src}".prices VALUES (1, 1250::money, '[0:1]={{-7,10}}'::numeric[]::money[]);
    "#
    ))
    .execute(&source_pool)
    .await
    .unwrap();
    let source = driver(&source_pool, &src)
        .fetch_table_for_compare("prices", &["id".into()], 100)
        .await
        .unwrap();
    let target = driver(&target_pool, &dst)
        .fetch_table_for_compare("prices", &["id".into()], 100)
        .await
        .unwrap();
    let diff = compare_table_data("prices", &["id".into()], source, target, false).unwrap();
    let sql = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
    driver(&target_pool, &dst)
        .execute_script(&split_sql_statements(&sql), false, &|_| {})
        .await
        .unwrap_or_else(|e| panic!("{e}\n{sql}"));
    let actual: (String, String) = sqlx::query_as(&format!(
        "SELECT amount::numeric::text, amounts::numeric[]::text FROM \"{dst}\".prices"
    ))
    .fetch_one(&target_pool)
    .await
    .unwrap();
    assert_eq!(actual, ("1250".into(), "[0:1]={-7,10}".into()));
    cleanup(&source_pool, &src, &dst).await;
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn nested_money_in_composites_is_rejected_instead_of_corrupted() {
    let pool = locale_pool("C").await;
    let schema = format!("ed_nested_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        r#"CREATE SCHEMA "{schema}";
        CREATE DOMAIN "{schema}".money_domain AS money;
        CREATE TYPE "{schema}".price_pair AS (amount "{schema}".money_domain, label text);
        CREATE TABLE "{schema}".nested (id int PRIMARY KEY, p "{schema}".price_pair[]);
    "#
    ))
    .execute(&pool)
    .await
    .unwrap();
    let d = driver(&pool, &schema);
    let err = match d
        .fetch_table_for_compare("nested", &["id".into()], 100)
        .await
    {
        Ok(_) => panic!("nested money must not be emitted in locale-dependent form"),
        Err(err) => err,
    };
    assert!(err.0.contains("money nested"), "{err}");
    let path = std::env::temp_dir().join(format!("ed-nested-{}.sql", uuid::Uuid::new_v4()));
    let result = run_export(
        Arc::new(d),
        ExportRequest {
            namespace: Some(schema.clone()),
            tables: vec!["nested".into()],
            options: ExportOptions {
                format: ExportFormat::Sql,
                delimiter: ',',
                include_header: true,
                utf8_bom: false,
            },
            output_path: path.clone(),
        },
        Arc::new(AtomicBool::new(false)),
        Arc::new(|_| {}),
    )
    .await;
    assert!(result.is_err());
    assert!(!path.exists());
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL and ja_JP.utf8 locale"]
async fn nested_composite_and_range_money_cross_locale_round_trip() {
    let source_pool = locale_pool("ja_JP.utf8").await;
    let target_pool = locale_pool("C").await;
    let suffix = uuid::Uuid::new_v4().simple();
    let src = format!("ed_nested_src_{suffix}");
    let dst = format!("ed_nested_dst_{suffix}");
    for schema in [&src, &dst] {
        sqlx::raw_sql(&format!(r#"CREATE SCHEMA "{schema}";
            CREATE TYPE "{schema}".pair AS (amount money, note text, tags text[], amounts money[]);
            CREATE TYPE "{schema}".money_range AS RANGE (subtype = money);
            CREATE TYPE "{schema}".outer_pair AS (inner_value "{schema}".pair, span "{schema}".money_range, note text);
            CREATE TABLE "{schema}".items (id int PRIMARY KEY, data "{schema}".outer_pair, span "{schema}".money_range);
        "#)).execute(&source_pool).await.unwrap();
    }
    sqlx::raw_sql(&format!(r#"INSERT INTO "{src}".items VALUES
        (1, ROW(ROW(1250::money, E'quote " and \\slash', '[0:1]={{x,y}}'::text[], '[0:2]={{1,3,NULL}}'::numeric[]::money[]),
            "{src}".money_range(10::money, 30::money, '[)'), 'outer'),
            "{src}".money_range(5::money, 20::money, '(]')),
        (2, ROW(ROW(NULL, '', '{{}}'::text[], ARRAY[]::money[]), 'empty'::"{src}".money_range, NULL),
            "{src}".money_range(NULL, 10::money, '()')),
        (4, ROW(ROW(NULL, NULL, NULL, NULL), NULL, NULL), NULL);
    "#)).execute(&source_pool).await.unwrap();
    sqlx::raw_sql(&format!(
        r#"INSERT INTO "{dst}".items VALUES
        (1, ROW(ROW(100::money, 'old', '{{old}}'::text[], ARRAY[1::money]),
            "{dst}".money_range(0::money, 1::money, '[)'), 'old'),
            "{dst}".money_range(0::money, 1::money, '[)')),
        (3, NULL, NULL);
    "#
    ))
    .execute(&target_pool)
    .await
    .unwrap();
    let source_driver = driver(&source_pool, &src);
    let target_driver = driver(&target_pool, &dst);
    let source = source_driver
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let target = target_driver
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let diff = compare_table_data("items", &["id".into()], source, target, false).unwrap();
    assert_eq!(
        (diff.inserts.len(), diff.updates.len(), diff.deletes.len()),
        (2, 1, 1)
    );
    let diff = serde_json::from_str(&serde_json::to_string(&diff).unwrap()).unwrap();
    let script = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
    target_driver
        .execute_script(&split_sql_statements(&script), false, &|_| {})
        .await
        .unwrap_or_else(|e| panic!("{e}\n{script}"));
    let target = target_driver
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let source = source_driver
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let same = compare_table_data("items", &["id".into()], source, target, false).unwrap();
    assert!(same.inserts.is_empty() && same.updates.is_empty() && same.deletes.is_empty());
    let actual: (String, String, String, String, String) = sqlx::query_as(&format!(
        "SELECT ((data).inner_value).amount::numeric::text, ((data).inner_value).note, array_dims(((data).inner_value).tags), array_dims(((data).inner_value).amounts), lower(span)::numeric::text FROM \"{dst}\".items WHERE id = 1"
    )).fetch_one(&target_pool).await.unwrap();
    assert_eq!(
        actual,
        (
            "1250.00".into(),
            "quote \" and \\slash".into(),
            "[0:1]".into(),
            "[0:2]".into(),
            "5.00".into()
        )
    );
    let all_null_composite: (bool, bool) = sqlx::query_as(&format!(
        "SELECT data IS DISTINCT FROM NULL, (data).inner_value IS DISTINCT FROM NULL FROM \"{dst}\".items WHERE id = 4"
    )).fetch_one(&target_pool).await.unwrap();
    assert_eq!(all_null_composite, (true, true));
    let path = std::env::temp_dir().join(format!("ed-nested-money-{}.sql", uuid::Uuid::new_v4()));
    run_export(
        Arc::new(driver(&source_pool, &src)),
        ExportRequest {
            namespace: Some(src.clone()),
            tables: vec!["items".into()],
            options: ExportOptions {
                format: ExportFormat::Sql,
                delimiter: ',',
                include_header: true,
                utf8_bom: false,
            },
            output_path: path.clone(),
        },
        Arc::new(AtomicBool::new(false)),
        Arc::new(|_| {}),
    )
    .await
    .unwrap();
    let exported = std::fs::read_to_string(&path).unwrap();
    std::fs::remove_file(path).unwrap();
    sqlx::query(&format!("TRUNCATE \"{dst}\".items"))
        .execute(&target_pool)
        .await
        .unwrap();
    target_driver
        .execute_script(&split_sql_statements(&exported), false, &|_| {})
        .await
        .unwrap_or_else(|e| panic!("{e}\n{exported}"));
    let source = source_driver
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let target = target_driver
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let same = compare_table_data("items", &["id".into()], source, target, false).unwrap();
    assert!(same.inserts.is_empty() && same.updates.is_empty() && same.deletes.is_empty());
    cleanup(&source_pool, &src, &dst).await;
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL and ja_JP.utf8 locale"]
async fn nested_money_precision_loss_rolls_back() {
    let source_pool = locale_pool("C").await;
    let target_pool = locale_pool("ja_JP.utf8").await;
    let suffix = uuid::Uuid::new_v4().simple();
    let src = format!("ed_nested_src_{suffix}");
    let dst = format!("ed_nested_dst_{suffix}");
    for schema in [&src, &dst] {
        sqlx::raw_sql(&format!(
            r#"CREATE SCHEMA "{schema}";
            CREATE TYPE "{schema}".pair AS (amount money, note text);
            CREATE TABLE "{schema}".items (id int PRIMARY KEY, data "{schema}".pair);
        "#
        ))
        .execute(&source_pool)
        .await
        .unwrap();
    }
    sqlx::raw_sql(&format!(
        r#"INSERT INTO "{src}".items VALUES
        (1, ROW(12::money, 'ok')), (2, ROW(12.34::money, 'must fail'))"#
    ))
    .execute(&source_pool)
    .await
    .unwrap();
    let source_driver = driver(&source_pool, &src);
    let target_driver = driver(&target_pool, &dst);
    let source = source_driver
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let target = target_driver
        .fetch_table_for_compare("items", &["id".into()], 100)
        .await
        .unwrap();
    let diff = compare_table_data("items", &["id".into()], source, target, false).unwrap();
    let script = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
    let result = target_driver
        .execute_script(&split_sql_statements(&script), false, &|_| {})
        .await;
    assert!(
        result.is_err(),
        "nested fractional money must not be rounded"
    );
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM \"{dst}\".items"))
        .fetch_one(&target_pool)
        .await
        .unwrap();
    assert_eq!(count, 0, "the whole sync must roll back");
    cleanup(&source_pool, &src, &dst).await;
}

#[tokio::test]
#[ignore = "requires ED_TRANSFER_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn nested_array_of_composites_with_money_is_rejected() {
    let pool = locale_pool("C").await;
    let schema = format!("ed_nested_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        r#"CREATE SCHEMA "{schema}";
        CREATE TYPE "{schema}".pair AS (amount money);
        CREATE TYPE "{schema}".outer_pair AS (items "{schema}".pair[]);
        CREATE TABLE "{schema}".nested (id int PRIMARY KEY, data "{schema}".outer_pair);
    "#
    ))
    .execute(&pool)
    .await
    .unwrap();
    let result = driver(&pool, &schema)
        .fetch_table_for_compare("nested", &["id".into()], 100)
        .await;
    assert!(
        result.is_err(),
        "unsupported nested arrays must fail before generating SQL"
    );
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}
