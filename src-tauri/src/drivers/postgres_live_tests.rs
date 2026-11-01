use crate::drivers::connect;
use crate::model::ConnectionConfig;

fn demo_config() -> ConnectionConfig {
    ConnectionConfig {
        id: "live".into(),
        name: "demo".into(),
        db_type: "postgres".into(),
        host: "localhost".into(),
        port: 5432,
        database: "toolsql_demo".into(),
        username: "postgres".into(),
        password: "postgres".into(),
        connection_string: String::new(),
        ssh_tunnel: None,
        ssl: None,
        advanced: None,
        schema_filter: None,
        group: None,
    }
}

#[tokio::test]
async fn postgres_live_all_functions() {
    if std::env::var("TOOLSQL_TEST_PG").is_err() {
        eprintln!("SKIP postgres_live_all_functions (set TOOLSQL_TEST_PG=1 to run)");
        return;
    }

    // connect (factory)
    let driver = connect(&demo_config()).await.expect("connect failed");
    eprintln!("[OK] connect            -> Arc<dyn Driver>");

    // ping
    driver.ping().await.expect("ping failed");
    eprintln!("[OK] ping               -> healthy");

    // list_databases (known: postgres driver returns empty)
    let dbs = driver
        .list_databases()
        .await
        .expect("list_databases failed");
    eprintln!(
        "[OK] list_databases     -> {} entries (postgres returns [])",
        dbs.len()
    );

    // list_tables
    let tables = driver.list_tables().await.expect("list_tables failed");
    let names: Vec<&str> = tables.iter().map(|t| t.name.as_str()).collect();
    eprintln!("[OK] list_tables        -> {:?}", names);
    assert!(
        names.contains(&"users") && names.contains(&"orders"),
        "expected users+orders"
    );
    assert!(
        !names.contains(&"active_users"),
        "view must be excluded (BASE TABLE only)"
    );

    // describe_table
    let cols = driver
        .describe_table("users")
        .await
        .expect("describe_table failed");
    eprintln!("[OK] describe_table     -> {} columns", cols.len());
    let id = cols.iter().find(|c| c.name == "id").expect("id column");
    assert!(id.is_pk, "id must be PK");
    let email = cols
        .iter()
        .find(|c| c.name == "email")
        .expect("email column");
    assert!(!email.nullable, "email must be NOT NULL");
    let full_name = cols
        .iter()
        .find(|c| c.name == "full_name")
        .expect("full_name column");
    assert!(full_name.nullable, "full_name must be nullable");
    for c in &cols {
        eprintln!(
            "       - {:<12} {:<14} pk={} null={}",
            c.name, c.data_type, c.is_pk, c.nullable
        );
    }

    // list_indexes
    let idx = driver
        .list_indexes("users")
        .await
        .expect("list_indexes failed");
    eprintln!("[OK] list_indexes       -> {} indexes", idx.len());
    assert!(
        idx.iter().any(|i| i.is_unique),
        "expected at least one unique index"
    );
    for i in &idx {
        eprintln!(
            "       - {:<22} unique={} type={}",
            i.name, i.is_unique, i.index_type
        );
    }

    // run_query (SELECT)
    let res = driver
        .run_query("SELECT id, email, full_name, is_active, balance FROM users ORDER BY id")
        .await
        .expect("select failed");
    eprintln!(
        "[OK] run_query SELECT   -> {} cols, {} rows",
        res.columns.len(),
        res.rows.len()
    );
    assert_eq!(res.rows.len(), 3, "expected 3 user rows");
    assert!(res.columns.contains(&"email".to_string()));
    let email_idx = res.column_index("email").expect("email column");
    let name_idx = res.column_index("full_name").expect("full_name column");
    let grace = res
        .rows
        .iter()
        .find(|r| r[email_idx] == serde_json::json!("grace@example.com"))
        .expect("grace row");
    assert!(
        grace[name_idx].is_null(),
        "grace.full_name must serialize as null"
    );

    // Duplicate column names survive positionally (P4 regression guard)
    let dup = driver
        .run_query("SELECT 1 AS id, 2 AS id")
        .await
        .expect("duplicate-column select failed");
    assert_eq!(dup.columns, vec!["id".to_string(), "id".to_string()]);
    assert_eq!(
        dup.rows,
        vec![vec![serde_json::json!(1), serde_json::json!(2)]]
    );

    // run_query (DML -> rows_affected)
    let upd = driver
        .run_query("UPDATE users SET is_active = true WHERE id = 3")
        .await
        .expect("update failed");
    eprintln!(
        "[OK] run_query UPDATE   -> rows_affected={:?}",
        upd.rows_affected
    );
    assert_eq!(upd.rows_affected, Some(1));

    eprintln!("\nALL POSTGRES DRIVER FUNCTIONS PASSED");
}

#[tokio::test]
async fn postgres_live_interleaved_namespaces_with_special_schema() {
    if std::env::var("TOOLSQL_TEST_PG").is_err() {
        eprintln!(
                "SKIP postgres_live_interleaved_namespaces_with_special_schema (set TOOLSQL_TEST_PG=1 to run)"
            );
        return;
    }

    let driver = connect(&demo_config()).await.expect("connect failed");
    driver
        .run_query("CREATE SCHEMA IF NOT EXISTS \"schema.with.dot\"")
        .await
        .expect("create special schema");
    driver
        .run_query_in(
            Some("schema.with.dot"),
            "CREATE TABLE IF NOT EXISTS items (id INT PRIMARY KEY, label TEXT NOT NULL)",
        )
        .await
        .expect("create items table in special schema");

    // Interleave queries across "public" and "schema.with.dot" without calling set_database
    let tables_special = driver
        .list_tables_in(Some("schema.with.dot"))
        .await
        .expect("list_tables_in special schema");
    assert!(tables_special.iter().any(|t| t.name == "items"));

    let tables_public = driver
        .list_tables_in(Some("public"))
        .await
        .expect("list_tables_in public");
    assert!(tables_public.iter().any(|t| t.name == "users"));

    let cols_special = driver
        .describe_table_in(Some("schema.with.dot"), "items")
        .await
        .expect("describe_table_in special schema");
    assert_eq!(cols_special.len(), 2);

    driver
        .run_query("DROP SCHEMA IF EXISTS \"schema.with.dot\" CASCADE")
        .await
        .expect("cleanup special schema");
}

#[tokio::test]
async fn postgres_live_batch_edit_json_column_with_expected() {
    if std::env::var("TOOLSQL_TEST_PG").is_err() {
        eprintln!(
                "SKIP postgres_live_batch_edit_json_column_with_expected (set TOOLSQL_TEST_PG=1 to run)"
            );
        return;
    }

    let driver = connect(&demo_config()).await.expect("connect failed");
    driver
            .run_query(
                "CREATE TABLE IF NOT EXISTS json_batch_test (id INT PRIMARY KEY, payload JSON, meta JSONB)",
            )
            .await
            .expect("create json_batch_test table");
    driver
        .run_query("TRUNCATE TABLE json_batch_test")
        .await
        .expect("truncate json_batch_test");
    driver
        .run_query(
            "INSERT INTO json_batch_test (id, payload, meta) VALUES (1, '{\"a\":1}', '{\"b\":2}')",
        )
        .await
        .expect("seed json_batch_test");

    let mut values = serde_json::Map::new();
    values.insert("payload".into(), serde_json::json!({"a": 2}));
    let mut expected = serde_json::Map::new();
    expected.insert("payload".into(), serde_json::json!({"a": 1}));

    let res = driver
        .apply_batch_edits(crate::model::BatchEditInput {
            table: "json_batch_test".into(),
            namespace: Some("public".into()),
            updates: vec![crate::model::UpdateRowInput {
                table: "json_batch_test".into(),
                namespace: Some("public".into()),
                pk_column: "id".into(),
                pk_value: serde_json::json!(1),
                values: values.clone(),
                expected: expected.clone(),
                ..Default::default()
            }],
            inserts: vec![],
            deletes: vec![],
        })
        .await
        .expect("apply_batch_edits on json column with expected should succeed");
    assert_eq!(res.rows_affected, Some(1));

    // Stale expected value should fail and roll back
    let stale_err = driver
        .apply_batch_edits(crate::model::BatchEditInput {
            table: "json_batch_test".into(),
            namespace: Some("public".into()),
            updates: vec![crate::model::UpdateRowInput {
                table: "json_batch_test".into(),
                namespace: Some("public".into()),
                pk_column: "id".into(),
                pk_value: serde_json::json!(1),
                values,
                expected,
                ..Default::default()
            }],
            inserts: vec![],
            deletes: vec![],
        })
        .await
        .err()
        .expect("stale expected on json column must fail");
    assert!(stale_err.0.contains("changed since the preview"));

    driver
        .run_query("DROP TABLE IF EXISTS json_batch_test")
        .await
        .expect("cleanup json_batch_test");
}
