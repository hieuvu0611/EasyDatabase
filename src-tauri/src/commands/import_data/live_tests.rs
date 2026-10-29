//! Run only against disposable databases: cargo test import_live -- --ignored --nocapture.
use super::*;
use crate::drivers::{mongo::MongoDriver, mysql::MysqlDriver, postgres::PostgresDriver};
use mongodb::bson::{doc, Bson, Document};
use sqlx::Row as _;
use std::sync::RwLock;

fn input_file(contents: &str) -> String {
    let path =
        std::env::temp_dir().join(format!("easydatabase-import-{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&path, contents).expect("write isolated import fixture");
    path.to_string_lossy().into_owned()
}

fn mapping(columns: &[&str]) -> HashMap<String, String> {
    columns
        .iter()
        .map(|name| ((*name).to_owned(), (*name).to_owned()))
        .collect()
}

#[tokio::test]
#[ignore = "requires TOOLSQL_IMPORT_TEST_PG pointing to a disposable PostgreSQL database"]
async fn import_live_postgres() {
    let url = std::env::var("TOOLSQL_IMPORT_TEST_PG").expect("disposable PostgreSQL URL");
    let pool = sqlx::PgPool::connect(&url)
        .await
        .expect("connect PostgreSQL");
    let schema = format!("ed_import_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA \"{schema}\""))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(&format!(
        "CREATE TABLE \"{schema}\".items (id integer PRIMARY KEY, code text, note text)"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let driver: Arc<dyn Driver> = Arc::new(PostgresDriver {
        pool: pool.clone(),
        schema: RwLock::new("public".into()),
        type_cache: RwLock::new(HashMap::new()),
    });
    let file = input_file("id,code,note\n1,00123,NULL\n2,0901234567,\n");
    import_file(
        Arc::clone(&driver),
        Some(schema.clone()),
        "items".into(),
        file.clone(),
        mapping(&["id", "code", "note"]),
        Format::Csv(CsvOptions::default()),
    )
    .await
    .unwrap();
    let result = sqlx::query(&format!(
        "SELECT id, code, note FROM \"{schema}\".items ORDER BY id"
    ))
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(result[0].get::<String, _>("code"), "00123");
    assert_eq!(result[0].get::<String, _>("note"), "NULL");
    assert_eq!(result[1].get::<String, _>("note"), "");
    let invalid = input_file("id,code,note\n,invalid,text\n");
    assert!(import_file(
        Arc::clone(&driver),
        Some(schema.clone()),
        "items".into(),
        invalid.clone(),
        mapping(&["id", "code", "note"]),
        Format::Csv(CsvOptions::default())
    )
    .await
    .is_err());
    let mut data = String::from("id,code,note\n");
    for id in 100..1100 {
        data.push_str(&format!("{id},ok,ok\n"));
    }
    data.push_str("100,duplicate,duplicate\n");
    let partial = input_file(&data);
    let error = import_file(
        driver,
        Some(schema.clone()),
        "items".into(),
        partial.clone(),
        mapping(&["id", "code", "note"]),
        Format::Csv(CsvOptions::default()),
    )
    .await
    .unwrap_err();
    assert!(error.to_string().contains("1000 rows"));
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM \"{schema}\".items"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1002);
    sqlx::query(&format!("DROP SCHEMA \"{schema}\" CASCADE"))
        .execute(&pool)
        .await
        .unwrap();
    for path in [file, invalid, partial] {
        std::fs::remove_file(path).unwrap();
    }
}

#[tokio::test]
#[ignore = "requires TOOLSQL_IMPORT_TEST_MYSQL pointing to a disposable MySQL server"]
async fn import_live_mysql() {
    let url = std::env::var("TOOLSQL_IMPORT_TEST_MYSQL").expect("disposable MySQL URL");
    let pool = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .expect("connect MySQL");
    let database = format!("ed_import_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE DATABASE `{database}`"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(&format!(
        "CREATE TABLE `{database}`.items (id INT PRIMARY KEY, code VARCHAR(64), note VARCHAR(64))"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let driver: Arc<dyn Driver> = Arc::new(MysqlDriver { pool: pool.clone() });
    let columns = driver
        .describe_table_in(Some(&database), "items")
        .await
        .unwrap();
    assert_eq!(columns.len(), 3);
    let file = input_file("id,code,note\n1,00123,NULL\n2,0901234567,\n");
    import_file(
        Arc::clone(&driver),
        Some(database.clone()),
        "items".into(),
        file.clone(),
        mapping(&["id", "code", "note"]),
        Format::Csv(CsvOptions::default()),
    )
    .await
    .unwrap();
    let rows = sqlx::query(&format!(
        "SELECT code, note FROM `{database}`.items ORDER BY id"
    ))
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(rows[0].get::<String, _>("code"), "00123");
    assert_eq!(rows[0].get::<String, _>("note"), "NULL");
    assert_eq!(rows[1].get::<String, _>("note"), "");
    sqlx::query("SET SESSION sql_mode = ''")
        .execute(&pool)
        .await
        .unwrap();
    let invalid = input_file("id,code,note\n,invalid,invalid\n");
    let error = import_file(
        driver,
        Some(database.clone()),
        "items".into(),
        invalid.clone(),
        mapping(&["id", "code", "note"]),
        Format::Csv(CsvOptions::default()),
    )
    .await
    .unwrap_err();
    assert!(error.to_string().contains("warning"));
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM `{database}`.items"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 2);
    sqlx::query(&format!("DROP DATABASE `{database}`"))
        .execute(&pool)
        .await
        .unwrap();
    std::fs::remove_file(file).unwrap();
    std::fs::remove_file(invalid).unwrap();
}

#[tokio::test]
#[ignore = "requires TOOLSQL_IMPORT_TEST_MONGO pointing to a disposable MongoDB server"]
async fn import_live_mongo() {
    let url = std::env::var("TOOLSQL_IMPORT_TEST_MONGO").expect("disposable MongoDB URL");
    let client = mongodb::Client::with_uri_str(url).await.unwrap();
    let database = format!("ed_import_{}", uuid::Uuid::new_v4().simple());
    let driver: Arc<dyn Driver> = Arc::new(MongoDriver::new(client.clone(), "unused".into()));
    let file = input_file("code,quantity,note\n00123,12,NULL\n");
    let options = CsvOptions {
        infer_columns: vec!["quantity".into()],
        null_mode: CsvNullMode::LiteralNull,
    };
    import_file(
        Arc::clone(&driver),
        Some(database.clone()),
        "items".into(),
        file.clone(),
        mapping(&["code", "quantity", "note"]),
        Format::Csv(options),
    )
    .await
    .unwrap();
    let collection = client.database(&database).collection::<Document>("items");
    let record = collection.find_one(doc! {}).await.unwrap().unwrap();
    assert_eq!(record.get("code"), Some(&Bson::String("00123".into())));
    assert!(matches!(
        record.get("quantity"),
        Some(Bson::Int64(12) | Bson::Int32(12))
    ));
    assert_eq!(record.get("note"), Some(&Bson::Null));
    let json =
        input_file("[{\"code\":\"0001\",\"quantity\":2},{\"code\":\"0002\",\"quantity\":3}]");
    import_file(
        driver,
        Some(database.clone()),
        "json_items".into(),
        json.clone(),
        mapping(&["code", "quantity"]),
        Format::Json,
    )
    .await
    .unwrap();
    assert_eq!(
        client
            .database(&database)
            .collection::<Document>("json_items")
            .count_documents(doc! {})
            .await
            .unwrap(),
        2
    );
    client.database(&database).drop().await.unwrap();
    for path in [file, json] {
        std::fs::remove_file(path).unwrap();
    }
}
