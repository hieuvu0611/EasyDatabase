//! Live round-trip: every value the grid displays must be writable back unchanged through
//! every write path. Needs a disposable PostgreSQL (creates and drops schema `ed_wt`):
//! `ED_WRITE_TEST_PG_URL=postgres://… cargo test write_round_trip -- --ignored`
use super::*;
use crate::model::{BatchEditInput, DeleteRowInput, InsertRowInput, UpdateRowInput};

const SCHEMA: &str = "ed_wt";

const SETUP: [&str; 6] = [
    "DROP SCHEMA IF EXISTS ed_wt CASCADE",
    "CREATE SCHEMA ed_wt",
    "CREATE EXTENSION IF NOT EXISTS hstore",
    "CREATE EXTENSION IF NOT EXISTS citext",
    "CREATE TYPE ed_wt.mood AS ENUM ('happy', 'bool_like', 'yes')",
    "CREATE TYPE ed_wt.pair AS (a int, b text)",
];

const TABLE: &str = "CREATE TABLE ed_wt.t (id int PRIMARY KEY, \
    c_interval interval, c_inet inet, c_cidr cidr, c_mac macaddr, c_money money, \
    c_timetz timetz, c_time time, c_bytea bytea, c_bit bit(3), c_varbit varbit, c_xml xml, \
    c_point point, c_box box, c_range int4range, c_daterange daterange, c_mr int4multirange, \
    c_tsv tsvector, c_tsq tsquery, c_mood ed_wt.mood, c_moods ed_wt.mood[], c_tags text[], \
    c_matrix int[], c_nums numeric[], c_jsons jsonb[], c_pair ed_wt.pair, c_char \"char\", \
    c_citext citext, c_hstore hstore, c_date date, c_ts timestamp, c_tstz timestamptz, \
    c_bc date, c_bcts timestamp, c_num numeric, c_nan numeric, c_f float8, c_uuid uuid, \
    c_json json, c_jsonb jsonb, c_bool bool, c_bpchar char(5), c_vc varchar(10), c_lsn pg_lsn)";

const ROW_1: &str = "INSERT INTO ed_wt.t VALUES (1, \
    '1 year 2 mons 3 days 04:05:06.5', '192.168.1.1/24', '10.0.0.0/8', '08:00:2b:01:02:03', 12.5, \
    '12:30-03:30', '24:00', '\\xdeadbeef', B'101', B'10', '<a>x</a>', \
    '(1,2)', '(1,2),(3,4)', '[1,5)', '[2024-01-01,)', '{[1,3),[5,7)}', \
    'a:1A b''c', 'fat & (rat | !cat) <-> dog:*A', 'yes', ARRAY['bool_like', 'happy']::ed_wt.mood[], \
    ARRAY['a,b', 'say \"hi\"', 'back\\slash', NULL, '{}'], '{{1,2},{3,NULL}}', '{1.2300,NaN}', \
    ARRAY['{\"x\":[1,\"y\"]}'::jsonb, '[1,2]'::jsonb, '\"hello\"'::jsonb, 'null'::jsonb, NULL], \
    ROW(1, 'x, \"y\"'), 'q', 'MiXeD', 'a=>1, b=>NULL', \
    'infinity', '-infinity', '2024-01-01 10:00:00+07', '0044-03-15 BC', '0044-03-15 12:00 BC', \
    1.2300, 'NaN', 'NaN', '550e8400-e29b-41d4-a716-446655440000', '{\"k\": [1, 2]}', '{\"k\": 1}', \
    true, 'abc', 'hello', '0/16B3748')";

async fn read_row(pool: &sqlx::PgPool, id: i32) -> serde_json::Map<String, Value> {
    let row = sqlx::query("SELECT * FROM ed_wt.t WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap_or_else(|e| panic!("read row {id}: {e}"));
    row.columns()
        .iter()
        .enumerate()
        .filter(|(_, c)| c.name() != "id")
        .map(|(i, c)| {
            let ty = classify_pg_type(c.type_info().name());
            (c.name().to_string(), decode_pg_cell(&row, i, ty))
        })
        .collect()
}

fn with_id(values: &serde_json::Map<String, Value>, id: i32) -> serde_json::Map<String, Value> {
    let mut out = values.clone();
    out.insert("id".into(), json!(id));
    out
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn nonstandard_array_bounds_survive_grid_update() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let schema = format!("ed_bounds_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; CREATE TABLE \"{schema}\".t (id int PRIMARY KEY, data int[], precise numeric[]); \
         INSERT INTO \"{schema}\".t VALUES (1, '[0:1][-1:0]={{{{1,2}},{{3,4}}}}', '[0:1]={{1.23,4.56}}')"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let displayed = driver
        .run_query("SELECT data, precise FROM t WHERE id = 1")
        .await
        .unwrap();
    let edited = displayed.rows[0][0]
        .as_str()
        .unwrap()
        .replace("\"2\"", "\"9\"");
    driver
        .update_row(UpdateRowInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            pk_column: "id".into(),
            pk_value: json!(1),
            values: serde_json::Map::from_iter([
                ("data".into(), json!(edited)),
                ("precise".into(), displayed.rows[0][1].clone()),
            ]),
            ..Default::default()
        })
        .await
        .unwrap();
    let (dimensions, first, edited, numeric_dims, numeric_value): (String, i32, i32, String, String) = sqlx::query_as(&format!(
        "SELECT array_dims(data), data[0][-1], data[0][0], array_dims(precise), precise[0]::text FROM \"{schema}\".t WHERE id = 1"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(dimensions, "[0:1][-1:0]");
    assert_eq!(first, 1);
    assert_eq!(edited, 9);
    assert_eq!(numeric_dims, "[0:1]");
    assert_eq!(numeric_value, "1.23");
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn changed_array_bounds_reject_lossy_updates_atomically() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let schema = format!("ed_bounds_guard_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; CREATE TABLE \"{schema}\".t (id int PRIMARY KEY, data money[], note int); \
         INSERT INTO \"{schema}\".t VALUES (1, ARRAY[1::money, 2::money], 0)"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let displayed = driver
        .run_query("SELECT data FROM t WHERE id = 1")
        .await
        .unwrap();
    sqlx::query(&format!(
        "UPDATE \"{schema}\".t SET data = '[0:1]={{1,2}}'::numeric[]::money[] WHERE id = 1"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let update = |values| UpdateRowInput {
        table: "t".into(),
        namespace: Some(schema.clone()),
        pk_column: "id".into(),
        pk_value: json!(1),
        values,
        ..Default::default()
    };
    let attempted = serde_json::Map::from_iter([("data".into(), displayed.rows[0][0].clone())]);
    let err = match driver.update_row(update(attempted.clone())).await {
        Ok(_) => panic!("a stale array without bounds must not be written"),
        Err(err) => err,
    };
    assert!(err.0.contains("non-default lower bounds"), "{err}");
    let batch = driver
        .apply_batch_edits(BatchEditInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            updates: vec![
                update(serde_json::Map::from_iter([("note".into(), json!(1))])),
                update(attempted),
            ],
            inserts: vec![],
            deletes: vec![],
        })
        .await;
    assert!(batch.is_err());
    let (dimensions, note): (String, i32) = sqlx::query_as(&format!(
        "SELECT array_dims(data), note FROM \"{schema}\".t WHERE id = 1"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(dimensions, "[0:1]");
    assert_eq!(note, 0, "the first batch update must roll back");
    driver
        .update_row(update(serde_json::Map::from_iter([(
            "note".into(),
            json!(2),
        )])))
        .await
        .unwrap();
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn array_primary_keys_do_not_target_a_different_lower_bound() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let schema = format!("ed_array_pk_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; \
         CREATE TABLE \"{schema}\".money_keys (k money[] PRIMARY KEY); \
         INSERT INTO \"{schema}\".money_keys VALUES ('[0:1]={{1,2}}'::numeric[]::money[]), (ARRAY[1::money,2::money]); \
         CREATE TABLE \"{schema}\".text_keys (k text[] PRIMARY KEY); \
         INSERT INTO \"{schema}\".text_keys VALUES ('[0:1]={{a,b}}'), (ARRAY['a','b']); \
         CREATE TABLE \"{schema}\".date_keys (k date[] PRIMARY KEY); \
         INSERT INTO \"{schema}\".date_keys VALUES ('[0:1]={{2020-01-01,2020-01-02}}'), (ARRAY['2020-01-01'::date,'2020-01-02'::date]);"
    ))
    .execute(&pool).await.unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let money = driver
        .run_query("SELECT k FROM money_keys WHERE array_lower(k, 1) = 0")
        .await
        .unwrap();
    assert_eq!(money.rows[0][0], json!("[0:1]={\"1.00\",\"2.00\"}"));
    let delete = |table: &str, key| DeleteRowInput {
        table: table.into(),
        namespace: Some(schema.clone()),
        pk_column: "k".into(),
        pk_value: key,
        ..Default::default()
    };
    driver
        .delete_row(delete("money_keys", money.rows[0][0].clone()))
        .await
        .unwrap();
    let remaining_money: i32 = sqlx::query_scalar(&format!(
        "SELECT array_lower(k, 1) FROM \"{schema}\".money_keys"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(remaining_money, 1);
    let text = driver
        .run_query("SELECT k FROM text_keys WHERE array_lower(k, 1) = 0")
        .await
        .unwrap();
    driver
        .delete_row(delete("text_keys", text.rows[0][0].clone()))
        .await
        .unwrap();
    let remaining: i32 = sqlx::query_scalar(&format!(
        "SELECT array_lower(k, 1) FROM \"{schema}\".text_keys"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(remaining, 1);
    let dates = driver
        .run_query("SELECT k FROM date_keys WHERE array_lower(k, 1) = 0")
        .await
        .unwrap();
    assert!(driver
        .delete_row(delete("date_keys", dates.rows[0][0].clone()))
        .await
        .is_err());
    let date_count: i64 =
        sqlx::query_scalar(&format!("SELECT count(*) FROM \"{schema}\".date_keys"))
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(date_count, 2);
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn composite_arrays_are_not_rewritten_without_bounds_metadata() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let schema = format!("ed_composite_bounds_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; CREATE TYPE \"{schema}\".pair AS (items int[], label text); \
         CREATE TABLE \"{schema}\".t (id int PRIMARY KEY, data \"{schema}\".pair, note int); \
         INSERT INTO \"{schema}\".t VALUES (1, ROW('[0:1]={{1,2}}'::int[], 'old'), 0)"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let update = |values| UpdateRowInput {
        table: "t".into(),
        namespace: Some(schema.clone()),
        pk_column: "id".into(),
        pk_value: json!(1),
        values,
        ..Default::default()
    };
    let result = driver
        .update_row(update(serde_json::Map::from_iter([(
            "data".into(),
            json!([[1, 2], "new"]),
        )])))
        .await;
    let error = match result {
        Ok(_) => panic!("composite with nested array must not be silently rewritten"),
        Err(err) => err,
    };
    assert!(error.0.contains("nested PostgreSQL arrays"), "{error}");
    driver
        .update_row(update(serde_json::Map::from_iter([(
            "note".into(),
            json!(1),
        )])))
        .await
        .unwrap();
    let (bounds, label, note): (String, String, i32) = sqlx::query_as(&format!(
        "SELECT array_dims((data).items), (data).label, note FROM \"{schema}\".t WHERE id = 1"
    ))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((bounds.as_str(), label.as_str(), note), ("[0:1]", "old", 1));
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn control_characters_survive_array_and_composite_edits() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL").unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let schema = format!("ed_control_{}", uuid::Uuid::new_v4().simple());
    sqlx::raw_sql(&format!(
        "CREATE SCHEMA \"{schema}\"; CREATE TYPE \"{schema}\".pair AS (label text, payload text); \
         CREATE TABLE \"{schema}\".t (id int PRIMARY KEY, tags text[], pair \"{schema}\".pair); \
         INSERT INTO \"{schema}\".t VALUES (1, ARRAY['old', 'a'||chr(1)||'b', E'\\\\xdead'], ROW('old', 'a'||chr(1)||'b'))"
    )).execute(&pool).await.unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(schema.clone()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let mut shown = driver
        .run_query("SELECT tags, pair FROM t WHERE id = 1")
        .await
        .unwrap()
        .rows
        .remove(0);
    shown[0][0] = json!("new");
    shown[1][0] = json!("new");
    driver
        .update_row(UpdateRowInput {
            table: "t".into(),
            namespace: Some(schema.clone()),
            pk_column: "id".into(),
            pk_value: json!(1),
            values: serde_json::Map::from_iter([
                ("tags".into(), shown[0].clone()),
                ("pair".into(), shown[1].clone()),
            ]),
            ..Default::default()
        })
        .await
        .unwrap();
    let stored: (String, String, String) = sqlx::query_as(&format!(
        "SELECT encode(convert_to(tags[2], 'UTF8'), 'hex'), encode(convert_to((pair).payload, 'UTF8'), 'hex'), tags[3] FROM \"{schema}\".t WHERE id = 1"
    )).fetch_one(&pool).await.unwrap();
    assert_eq!(stored, ("610162".into(), "610162".into(), "\\xdead".into()));
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn write_round_trip_preserves_every_displayed_type() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL")
        .unwrap_or_else(|e| panic!("ED_WRITE_TEST_PG_URL: {e}"));
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    for sql in SETUP.iter().chain([TABLE, ROW_1].iter()) {
        sqlx::query(sql)
            .execute(&pool)
            .await
            .unwrap_or_else(|e| panic!("{sql}: {e}"));
    }
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new(SCHEMA.into()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let shown = read_row(&pool, 1).await;
    assert!(
        shown.values().all(|v| !v.is_null()),
        "every column displays: {shown:?}"
    );
    let grid_result = driver
        .run_query_in(Some(SCHEMA), "SELECT * FROM t WHERE id = 1")
        .await
        .unwrap();
    let grid_values: serde_json::Map<String, Value> = grid_result
        .columns
        .into_iter()
        .zip(grid_result.rows.into_iter().next().unwrap())
        .filter(|(name, _)| name != "id")
        .collect();
    assert_eq!(
        grid_values, shown,
        "grid query must show the decoded values"
    );

    // insert_row with exactly what the grid shows.
    driver
        .insert_row(InsertRowInput {
            table: "t".into(),
            namespace: Some(SCHEMA.into()),
            values: with_id(&shown, 2),
        })
        .await
        .unwrap();
    assert_eq!(read_row(&pool, 2).await, shown, "insert_row");

    // update_row into an all-NULL row.
    sqlx::query("INSERT INTO ed_wt.t (id) VALUES (3)")
        .execute(&pool)
        .await
        .unwrap();
    let r = driver
        .update_row(UpdateRowInput {
            table: "t".into(),
            namespace: Some(SCHEMA.into()),
            pk_column: "id".into(),
            pk_value: json!(3),
            values: shown.clone(),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(r.rows_affected, Some(1));
    assert_eq!(read_row(&pool, 3).await, shown, "update_row");

    // Batch: optimistic-lock predicates must match every displayed value; insert + delete.
    let r = driver
        .apply_batch_edits(BatchEditInput {
            table: "t".into(),
            namespace: Some(SCHEMA.into()),
            updates: vec![UpdateRowInput {
                table: "t".into(),
                namespace: Some(SCHEMA.into()),
                pk_column: "id".into(),
                pk_value: json!(3),
                values: shown.clone(),
                expected: shown.clone(),
                ..Default::default()
            }],
            inserts: vec![InsertRowInput {
                table: "t".into(),
                namespace: Some(SCHEMA.into()),
                values: with_id(&shown, 4),
            }],
            deletes: vec![DeleteRowInput {
                table: "t".into(),
                namespace: Some(SCHEMA.into()),
                pk_column: "id".into(),
                pk_value: json!(2),
                ..Default::default()
            }],
        })
        .await
        .unwrap();
    assert_eq!(r.rows_affected, Some(3));
    assert_eq!(read_row(&pool, 4).await, shown, "batch insert");

    // Import path.
    let columns: Vec<String> = with_id(&shown, 5).keys().cloned().collect();
    let row: Vec<Value> = with_id(&shown, 5).values().cloned().collect();
    driver
        .bulk_insert_in(Some(SCHEMA), "t", &columns, vec![row])
        .await
        .unwrap();
    assert_eq!(read_row(&pool, 5).await, shown, "bulk insert");
    let json_arrays_match: bool = sqlx::query_scalar(
        "SELECT bool_and(t.c_jsons IS NOT DISTINCT FROM original.c_jsons) \
         FROM ed_wt.t t CROSS JOIN ed_wt.t original WHERE original.id = 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        json_arrays_match,
        "JSON arrays and JSON null must survive writes"
    );

    for value in ["1e-400", "4e-324"] {
        driver
            .update_row(UpdateRowInput {
                table: "t".into(),
                namespace: Some(SCHEMA.into()),
                pk_column: "id".into(),
                pk_value: json!(5),
                values: serde_json::Map::from_iter([("c_num".into(), json!(value))]),
                ..Default::default()
            })
            .await
            .unwrap();
        let matches: bool =
            sqlx::query_scalar("SELECT c_num = $1::text::numeric FROM ed_wt.t WHERE id = 5")
                .bind(value)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(matches, "numeric value {value} must remain exact");
    }

    // The SQL console path (run_statements) re-renders MONEY with the session scale.
    let console = driver
        .run_query("SELECT 12.5::money AS m, ARRAY[1.5::money] AS ms, c_interval FROM ed_wt.t WHERE id = 1")
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(&console.rows).unwrap(),
        json!([["12.50", ["1.50"], "1 year 2 mons 3 days 04:05:06.5"]])
    );

    sqlx::query("DROP SCHEMA ed_wt CASCADE")
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires ED_WRITE_TEST_PG_URL pointing to a disposable PostgreSQL"]
async fn delete_by_displayed_exotic_primary_key() {
    let url = std::env::var("ED_WRITE_TEST_PG_URL")
        .unwrap_or_else(|e| panic!("ED_WRITE_TEST_PG_URL: {e}"));
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    for sql in [
        "DROP SCHEMA IF EXISTS ed_wk CASCADE",
        "CREATE SCHEMA ed_wk",
        "CREATE TYPE ed_wk.mood AS ENUM ('bool_like')",
        "CREATE TABLE ed_wk.k (ip inet, m ed_wk.mood, span interval, PRIMARY KEY (ip, m, span))",
        "INSERT INTO ed_wk.k VALUES ('::1', 'bool_like', '1 day 02:00:00')",
    ] {
        sqlx::query(sql).execute(&pool).await.unwrap();
    }
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new("ed_wk".into()),
        type_cache: std::sync::RwLock::new(HashMap::new()),
    };
    let row = sqlx::query("SELECT ip, m, span FROM ed_wk.k")
        .fetch_one(&pool)
        .await
        .unwrap();
    let shown: Vec<Value> = (0..3)
        .map(|i| {
            decode_pg_cell(
                &row,
                i,
                classify_pg_type(row.columns()[i].type_info().name()),
            )
        })
        .collect();
    assert_eq!(
        shown,
        vec![json!("::1"), json!("bool_like"), json!("1 day 02:00:00")]
    );
    let r = driver
        .delete_row(DeleteRowInput {
            table: "k".into(),
            namespace: Some("ed_wk".into()),
            pk_columns: vec!["ip".into(), "m".into(), "span".into()],
            pk_values: shown,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(r.rows_affected, Some(1));
    sqlx::query("DROP SCHEMA ed_wk CASCADE")
        .execute(&pool)
        .await
        .unwrap();
}
