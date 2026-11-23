use super::*;
use crate::db;
use crate::drivers::Driver;
use crate::model::ConnectionConfig;
use mongodb::bson::Bson;

#[test]
fn test_parse_mongo_insert_statement() {
    let stmt = "db.users.insert({\"name\": \"Alice\", \"age\": 30});";
    let (coll, json_str) = parse_mongo_insert_statement(stmt).unwrap();
    assert_eq!(coll, "users");
    assert_eq!(json_str, "{\"name\": \"Alice\", \"age\": 30}");

    let stmt2 = "db.orders.insertOne({ \"id\": 1 });";
    let (coll2, json_str2) = parse_mongo_insert_statement(stmt2).unwrap();
    assert_eq!(coll2, "orders");
    assert_eq!(json_str2, "{ \"id\": 1 }");

    let stmt3 = "db.getCollection(\"audit.logs\").insertOne({ \"id\": 2 });";
    let (coll3, json_str3) = parse_mongo_insert_statement(stmt3).unwrap();
    assert_eq!(coll3, "audit.logs");
    assert_eq!(json_str3, "{ \"id\": 2 }");

    let stmt4 =
        "db.getCollection(\"audit.logs\").insertMany([{\"id\": 3}, {\"id\": 4}], {\"ordered\": false});";
    let (coll4, json_str4) = parse_mongo_insert_statement(stmt4).unwrap();
    assert_eq!(coll4, "audit.logs");
    assert_eq!(json_str4, "[{\"id\": 3}, {\"id\": 4}]");
    let parsed_docs = parse_json_docs_array(&json_str4).unwrap();
    assert_eq!(parsed_docs.len(), 2);

    let non_insert = "db.users.find({})";
    assert!(parse_mongo_insert_statement(non_insert).is_none());
}

#[tokio::test]
async fn mongo_resolve_db_interleaved_and_concurrent_namespaces() {
    let client = mongodb::Client::with_uri_str("mongodb://localhost:27017")
        .await
        .expect("lazy mongo client");
    let driver = std::sync::Arc::new(MongoDriver::new(client, "default_db".to_string()));

    assert_eq!(driver.resolve_db(None), "default_db");
    assert_eq!(driver.resolve_db(Some("")), "default_db");
    assert_eq!(driver.resolve_db(Some("  ")), "default_db");
    assert_eq!(driver.resolve_db(Some("analytics")), "analytics");
    assert_eq!(driver.resolve_db(Some("db.with.dot")), "db.with.dot");

    let mut handles = Vec::new();
    for idx in 0..8 {
        let d = std::sync::Arc::clone(&driver);
        handles.push(tokio::spawn(async move {
            let target = if idx % 2 == 0 {
                "tenant_alpha"
            } else {
                "tenant.beta"
            };
            assert_eq!(d.resolve_db(Some(target)), target);
        }));
    }
    driver.set_database("switched_db").await.unwrap();
    for h in handles {
        h.await.unwrap();
    }
    assert_eq!(driver.resolve_db(None), "switched_db");
    assert_eq!(driver.current_namespace(), Some("switched_db".to_string()));
}

fn mongo_config() -> ConnectionConfig {
    ConnectionConfig {
        id: "test-mongo".into(),
        name: "Test Mongo".into(),
        db_type: "mongodb".into(),
        host: "localhost".into(),
        port: 27017,
        database: "test".into(),
        username: String::new(),
        password: String::new(),
        connection_string: "mongodb://localhost:27017".into(),
        ssh_tunnel: None,
        ssl: None,
        advanced: None,
        schema_filter: None,
        group: None,
    }
}

#[tokio::test]
async fn mongo_live_connection() {
    if std::env::var("TOOLSQL_TEST_MONGO").is_err() {
        eprintln!("SKIP mongo_live_connection (set TOOLSQL_TEST_MONGO=1 to run)");
        return;
    }

    let config = mongo_config();
    let (client, _default_db) = db::connect_mongo(&config.connection_string)
        .await
        .expect("connect_mongo failed");
    let driver = MongoDriver::new(client, config.database.clone());

    // ping
    driver.ping().await.expect("ping failed");
    eprintln!("[OK] ping               -> healthy");

    // list_databases
    let dbs = driver
        .list_databases()
        .await
        .expect("list_databases failed");
    eprintln!("[OK] list_databases     -> {} entries", dbs.len());

    // list_schemas
    let schemas = driver.list_schemas().await.expect("list_schemas failed");
    eprintln!("[OK] list_schemas      -> {} entries", schemas.len());

    // set_database and list_tables
    if !dbs.is_empty() {
        driver
            .set_database(&dbs[0])
            .await
            .expect("set_database failed");
        eprintln!("[OK] set_database      -> switched to {}", dbs[0]);

        let tables = driver.list_tables().await.expect("list_tables failed");
        eprintln!("[OK] list_tables      -> {} collections", tables.len());

        if !tables.is_empty() {
            let first_table = &tables[0].name;
            eprintln!("[OK] Testing collection: {}", first_table);

            // describe_table
            let columns = driver
                .describe_table(first_table)
                .await
                .expect("describe_table failed");
            eprintln!("[OK] describe_table    -> {} columns", columns.len());

            // list_indexes
            let indexes = driver
                .list_indexes(first_table)
                .await
                .expect("list_indexes failed");
            eprintln!("[OK] list_indexes     -> {} indexes", indexes.len());
        }
    }

    eprintln!("[OK] All MongoDB tests passed!");
}

#[test]
fn import_cell_parses_extended_json_text_from_csv() {
    let oid = "6afdab35980da8c9288a05fb";
    let cell = serde_json::json!(format!("{{\"$oid\":\"{oid}\"}}"));
    assert_eq!(
        import_cell_to_bson(&cell).unwrap(),
        Bson::ObjectId(mongodb::bson::oid::ObjectId::parse_str(oid).unwrap())
    );
    let date = serde_json::json!("{\"$date\":\"2026-11-18T13:42:13.557Z\"}");
    assert!(matches!(
        import_cell_to_bson(&date).unwrap(),
        Bson::DateTime(_)
    ));
    let nested = serde_json::json!("{\"city\":\"HN\"}");
    assert!(matches!(
        import_cell_to_bson(&nested).unwrap(),
        Bson::Document(_)
    ));
    let list = serde_json::json!("[\"a\",\"b\"]");
    assert!(matches!(
        import_cell_to_bson(&list).unwrap(),
        Bson::Array(_)
    ));
}

#[test]
fn import_cell_keeps_plain_and_invalid_json_text_as_string() {
    for text in ["An; \"quoted\"", "{not json", "[1, 2", "  plain  "] {
        assert_eq!(
            import_cell_to_bson(&serde_json::json!(text)).unwrap(),
            Bson::String(text.into())
        );
    }
    assert_eq!(
        import_cell_to_bson(&serde_json::json!(5)).unwrap(),
        Bson::Int64(5)
    );
}
