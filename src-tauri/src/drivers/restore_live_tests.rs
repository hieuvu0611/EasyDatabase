#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::mongo::MongoDriver;
use super::{
    mysql::MysqlDriver,
    redis::{RedisConnection, RedisDriver},
    Driver,
};
use crate::restore_cancellation::RestoreCancellation;
use futures_util::TryStreamExt;
use mongodb::bson::Document;
use sqlx::PgPool;

#[tokio::test]
#[ignore = "needs a disposable MySQL (RESTORE_TEST_MYSQL_URL)"]
async fn mysql_restore_honors_configured_query_timeout() {
    let url = std::env::var("RESTORE_TEST_MYSQL_URL").unwrap();
    let pool = crate::db::connect_mysql(&url, 1, 5, Some(100))
        .await
        .unwrap();
    let driver = MysqlDriver::new(pool);
    let error = driver
        .execute_script_in(
            None,
            &["SELECT 1 WHERE SLEEP(2) = 0".into()],
            false,
            &|_| {},
            None,
        )
        .await
        .expect_err("restore query must honor the pool's execution timeout");
    assert!(
        error
            .to_string()
            .contains("maximum statement execution time"),
        "{error}"
    );
}

#[tokio::test]
#[ignore = "needs a disposable MySQL (RESTORE_TEST_MYSQL_URL)"]
async fn mysql_restore_uses_requested_database_and_keeps_session_state() {
    let url = std::env::var("RESTORE_TEST_MYSQL_URL").unwrap();
    let pool = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let driver = MysqlDriver::new(pool.clone());
    let database = format!("restore`{}", uuid::Uuid::new_v4().simple());
    let quoted = super::mysql::quote_ident(&database);
    sqlx::query(&format!("CREATE DATABASE {quoted}"))
        .execute(&pool)
        .await
        .unwrap();
    let statements = vec![
        "CREATE TABLE test (id INT)".into(),
        "SET @restore_value = 42".into(),
        "INSERT INTO test VALUES (@restore_value)".into(),
    ];
    driver
        .execute_script_in(Some(&database), &statements, false, &|_| {}, None)
        .await
        .unwrap();
    let value: i32 = sqlx::query_scalar(&format!("SELECT id FROM {quoted}.test"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(value, 42);
    let selected: Option<String> = sqlx::query_scalar("SELECT DATABASE()")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_ne!(selected.as_deref(), Some(database.as_str()));
    sqlx::query(&format!("DROP DATABASE {quoted}"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "needs a disposable MySQL (RESTORE_TEST_MYSQL_URL)"]
async fn mysql_restore_cancel_stops_after_completed_statement() {
    let url = std::env::var("RESTORE_TEST_MYSQL_URL").unwrap();
    let pool = sqlx::MySqlPool::connect(&url).await.unwrap();
    let driver = MysqlDriver::new(pool.clone());
    let name = format!("restore_cancel_{}", uuid::Uuid::new_v4().simple());
    let statements = vec![
        format!("CREATE TABLE `{name}` (id INT)"),
        format!("INSERT INTO `{name}` VALUES (1)"),
    ];
    let cancel = RestoreCancellation::default();
    let result = driver
        .execute_script_in(
            None,
            &statements,
            false,
            &|n| {
                if n == 1 {
                    assert!(cancel.cancel());
                }
            },
            Some(&cancel),
        )
        .await
        .unwrap();
    assert!(result.cancelled);
    let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM `{name}`"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    let final_cancel = RestoreCancellation::default();
    let completed = driver
        .execute_script_in(
            None,
            &[format!("INSERT INTO `{name}` VALUES (1)")],
            false,
            &|_| {
                assert!(!final_cancel.cancel());
            },
            Some(&final_cancel),
        )
        .await
        .unwrap();
    assert!(!completed.cancelled);
    sqlx::query(&format!("DROP TABLE `{name}`"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "needs a disposable Redis (RESTORE_TEST_REDIS_URL)"]
async fn redis_restore_cancel_stops_after_completed_command() {
    let url = std::env::var("RESTORE_TEST_REDIS_URL").unwrap();
    let client = ::redis::Client::open(url).unwrap();
    let manager = RedisConnection::connect(&client).await.unwrap();
    let driver = RedisDriver::new(client, manager).await;
    let prefix = format!("restore_cancel_{}", uuid::Uuid::new_v4().simple());
    let statements = vec![format!("SET {prefix}_one 1"), format!("SET {prefix}_two 2")];
    let cancel = RestoreCancellation::default();
    let result = driver
        .execute_script_in(
            None,
            &statements,
            false,
            &|n| {
                if n == 1 {
                    assert!(cancel.cancel());
                }
            },
            Some(&cancel),
        )
        .await
        .unwrap();
    assert!(result.cancelled);
    let mut conn = driver
        .client
        .get_multiplexed_async_connection()
        .await
        .unwrap();
    let values: Vec<Option<String>> = ::redis::cmd("MGET")
        .arg(format!("{prefix}_one"))
        .arg(format!("{prefix}_two"))
        .query_async(&mut conn)
        .await
        .unwrap();
    assert_eq!(values, vec![Some("1".into()), None]);
    let final_cancel = RestoreCancellation::default();
    let completed = driver
        .execute_script_in(
            None,
            &[format!("SET {prefix}_last 3"), "-- trailing comment".into()],
            false,
            &|n| {
                if n == 1 {
                    assert!(!final_cancel.cancel());
                }
            },
            Some(&final_cancel),
        )
        .await
        .unwrap();
    assert!(!completed.cancelled);
    let _: usize = ::redis::cmd("DEL")
        .arg(format!("{prefix}_one"))
        .arg(format!("{prefix}_last"))
        .query_async(&mut conn)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "needs a disposable PostgreSQL (ED_TEST_PG_URL)"]
async fn pg_restore_cancel_rolls_back_before_the_next_statement() {
    let url = std::env::var("ED_TEST_PG_URL").expect("ED_TEST_PG_URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let name = format!("restore_cancel_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA {}", name))
        .execute(&pool)
        .await
        .unwrap();
    let cancel = crate::restore_cancellation::RestoreCancellation::default();
    let statements = vec![
        "CREATE TABLE test (id integer)".into(),
        "INSERT INTO test VALUES (1)".into(),
    ];
    let result = super::postgres_backup::execute_script(
        &pool,
        &name,
        &statements,
        false,
        &|n| {
            if n == 1 {
                assert!(cancel.cancel());
            }
        },
        Some(&cancel),
    )
    .await
    .unwrap();
    assert!(result.cancelled);
    let exists: Option<String> = sqlx::query_scalar("SELECT to_regclass($1)::text")
        .bind(format!("{name}.test"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(exists.is_none());
    sqlx::query(&format!("DROP SCHEMA {} CASCADE", name))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "needs a disposable PostgreSQL (ED_TEST_PG_URL)"]
async fn pg_restore_cancel_during_running_statement_waits_then_rolls_back() {
    use std::sync::Arc;
    use std::time::Duration;

    let url = std::env::var("ED_TEST_PG_URL").expect("ED_TEST_PG_URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let observer = PgPool::connect(&url).await.unwrap();
    let name = format!("restore_cancel_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA {}", name))
        .execute(&observer)
        .await
        .unwrap();
    let cancel = Arc::new(crate::restore_cancellation::RestoreCancellation::default());
    let task_cancel = cancel.clone();
    let task_name = name.clone();
    let marker = format!("restore_sleep_{}", uuid::Uuid::new_v4().simple());
    let statement = format!("SELECT pg_sleep(2) /* {marker} */");
    let task = tokio::spawn(async move {
        let statements = vec![
            "CREATE TABLE test (id integer)".into(),
            statement,
            "INSERT INTO test VALUES (1)".into(),
        ];
        super::postgres_backup::execute_script(
            &pool,
            &task_name,
            &statements,
            false,
            &|_| {},
            Some(&task_cancel),
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let active: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE state = 'active' AND query LIKE $1)")
                .bind(format!("SELECT pg_sleep(2) /* {marker} */%"))
                .fetch_one(&observer).await.unwrap();
            if active { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("restore never entered the running statement");
    assert!(cancel.cancel());
    assert!(!task.is_finished());
    assert!(task.await.unwrap().unwrap().cancelled);
    let exists: Option<String> = sqlx::query_scalar("SELECT to_regclass($1)::text")
        .bind(format!("{name}.test"))
        .fetch_one(&observer)
        .await
        .unwrap();
    assert!(exists.is_none());
    sqlx::query(&format!("DROP SCHEMA {} CASCADE", name))
        .execute(&observer)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "needs a disposable MongoDB 8.1 or later (TOOLSQL_TEST_MONGO_8_1_URL)"]
async fn mongo_backup_reads_collections_with_new_validation_actions() {
    use mongodb::bson::doc;

    let uri = std::env::var("TOOLSQL_TEST_MONGO_8_1_URL").unwrap();
    let client = mongodb::Client::with_uri_str(uri).await.unwrap();
    let name = format!("backup_validator_{}", uuid::Uuid::new_v4().simple());
    let source = client.database(&name);
    let driver = MongoDriver::new(client, name);

    let dump = async {
        source
            .run_command(doc! {
                "create": "orders",
                "validator": { "qty": { "$type": "int" } },
                "validationAction": "errorAndLog",
            })
            .await?;
        source
            .collection::<Document>("orders")
            .insert_one(doc! { "_id": "order-1", "qty": 2_i32 })
            .await?;
        driver.generate_logical_dump_in(None).await
    }
    .await;

    source.drop().await.unwrap();
    let dump = dump.unwrap();
    assert!(dump.contains(r#"db.orders.insert({"_id":"order-1","qty":{"$numberInt":"2"}});"#));
}

#[tokio::test]
#[ignore = "needs a disposable MongoDB (TOOLSQL_TEST_MONGO_STANDALONE_URL)"]
async fn mongo_backup_restores_stored_javascript() {
    use mongodb::bson::{doc, Bson};

    let uri = std::env::var("TOOLSQL_TEST_MONGO_STANDALONE_URL").unwrap();
    let client = mongodb::Client::with_uri_str(uri).await.unwrap();
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let source = client.database(&format!("backup_js_src_{suffix}"));
    let target = client.database(&format!("backup_js_dst_{suffix}"));
    let driver = MongoDriver::new(client, source.name().to_owned());
    let script = doc! {
        "_id": "double",
        "value": Bson::JavaScriptCode("function (n) { return n * 2; }".into()),
    };

    let restored = async {
        source
            .collection::<Document>("system.js")
            .insert_one(&script)
            .await?;
        let dump = driver.generate_logical_dump_in(None).await?;
        let statements = crate::commands::backup_import::parse_backup_statements(&dump);
        driver
            .execute_script_in(Some(target.name()), &statements, false, &|_| {}, None)
            .await?;
        let restored = target
            .collection::<Document>("system.js")
            .find_one(doc! { "_id": "double" })
            .await?;
        Ok::<_, crate::error::AppError>(restored)
    }
    .await;

    target.drop().await.unwrap();
    source.drop().await.unwrap();
    assert_eq!(restored.unwrap(), Some(script));
}

#[tokio::test]
#[ignore = "needs a disposable MongoDB (TOOLSQL_TEST_MONGO_STANDALONE_URL)"]
async fn mongo_backup_restores_a_view_in_a_different_database() {
    use mongodb::bson::{doc, oid::ObjectId};
    use mongodb::results::CollectionType;

    let uri = std::env::var("TOOLSQL_TEST_MONGO_STANDALONE_URL").unwrap();
    let client = mongodb::Client::with_uri_str(uri).await.unwrap();
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let source = client.database(&format!("backup_src_{suffix}"));
    let target = client.database(&format!("backup_dst_{suffix}"));
    let driver = MongoDriver::new(client, source.name().to_owned());
    let order = doc! { "_id": ObjectId::new(), "region": "Hanoi", "qty": 2_i32 };
    source
        .collection::<Document>("orders")
        .insert_one(&order)
        .await
        .unwrap();
    source
        .run_command(doc! {
            "create": "orders.hanoi",
            "viewOn": "orders",
            "pipeline": [{ "$match": { "region": "hanoi" } }],
            "collation": { "locale": "en", "strength": 2 },
        })
        .await
        .unwrap();

    let dump = driver.generate_logical_dump_in(None).await.unwrap();
    let statements = crate::commands::backup_import::parse_backup_statements(&dump);
    let result = async {
        driver
            .execute_script_in(Some(target.name()), &statements, false, &|_| {}, None)
            .await?;
        let view = target
            .list_collections()
            .filter(doc! { "name": "orders.hanoi" })
            .await?
            .try_next()
            .await?
            .expect("restored destination view");
        let restored = target
            .collection::<Document>("orders.hanoi")
            .find_one(doc! {})
            .await?;
        assert_eq!(view.collection_type, CollectionType::View);
        assert_eq!(restored, Some(order));
        assert!(!dump.contains(".system.views"));
        Ok::<(), crate::error::AppError>(())
    }
    .await;
    target.drop().await.unwrap();
    source.drop().await.unwrap();
    result.unwrap();
}

#[tokio::test]
#[ignore = "needs a disposable MongoDB (TOOLSQL_TEST_MONGO_STANDALONE_URL)"]
async fn mongo_restore_rebuilds_views_from_legacy_backups() {
    use mongodb::bson::doc;
    use mongodb::results::CollectionType;

    let uri = std::env::var("TOOLSQL_TEST_MONGO_STANDALONE_URL").unwrap();
    let client = mongodb::Client::with_uri_str(uri).await.unwrap();
    let name = format!("restore_legacy_{}", uuid::Uuid::new_v4().simple());
    let target = client.database(&name);
    let driver = MongoDriver::new(client, name);
    let statements = crate::commands::backup_import::parse_backup_statements(
        r#"
        // EasyDatabase MongoDB Logical Backup
        db.orders.insert({"qty": {"$numberInt": "2"}});
        db.getCollection("orders.active").insert({"qty": {"$numberInt": "2"}});
        db.getCollection("system.views").insert({"_id":"source.orders.active","viewOn":"orders","pipeline":[{"$match":{"qty":{"$gte":1}}}]});
        "#,
    );
    let result = async {
        driver.execute_script(&statements, false, &|_| {}).await?;
        let view = target
            .list_collections()
            .filter(doc! { "name": "orders.active" })
            .await?
            .try_next()
            .await?
            .expect("restored legacy view");
        assert_eq!(view.collection_type, CollectionType::View);
        assert_eq!(
            target
                .collection::<Document>("orders.active")
                .count_documents(doc! {})
                .await?,
            1
        );
        Ok::<(), crate::error::AppError>(())
    }
    .await;
    target.drop().await.unwrap();
    result.unwrap();
}

#[tokio::test]
#[ignore = "needs a disposable MongoDB (TOOLSQL_TEST_MONGO_STANDALONE_URL)"]
async fn mongo_restore_cancel_keeps_written_batch_but_stops_before_next_batch() {
    let uri = std::env::var("TOOLSQL_TEST_MONGO_STANDALONE_URL").unwrap();
    let client = mongodb::Client::with_uri_str(uri).await.unwrap();
    let name = format!("restore_cancel_{}", uuid::Uuid::new_v4().simple());
    let driver = MongoDriver::new(client.clone(), name.clone());
    let cancel = crate::restore_cancellation::RestoreCancellation::default();
    let statements: Vec<String> = (0..1001)
        .map(|i| format!("db.items.insertOne({{\"n\":{i}}});"))
        .collect();
    let result = driver
        .execute_script_in(
            Some(&name),
            &statements,
            false,
            &|n| {
                if n == 1 {
                    assert!(cancel.cancel());
                }
            },
            Some(&cancel),
        )
        .await
        .unwrap();
    assert!(result.cancelled);
    let db = client.database(&name);
    assert_eq!(
        db.collection::<Document>("items")
            .count_documents(mongodb::bson::doc! {})
            .await
            .unwrap(),
        1000
    );
    let final_cancel = RestoreCancellation::default();
    let completed = driver
        .execute_script_in(
            Some(&name),
            &["db.last.insertOne({\"n\":1});".into()],
            false,
            &|_| {
                assert!(!final_cancel.cancel());
            },
            Some(&final_cancel),
        )
        .await
        .unwrap();
    assert!(!completed.cancelled);
    db.drop().await.unwrap();
}
