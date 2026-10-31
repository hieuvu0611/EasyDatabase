#![allow(clippy::expect_used, clippy::unwrap_used)]

use super::*;
use std::time::Duration;

#[tokio::test]
#[ignore = "requires a disposable MySQL database in TOOLSQL_TEST_MYSQL_URI"]
async fn stop_waits_for_active_statement_and_prevents_the_next_one() {
    let uri = std::env::var("TOOLSQL_TEST_MYSQL_URI").expect("test MySQL URI");
    let pool = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(3)
        .connect(&uri)
        .await
        .unwrap();
    let driver = Arc::new(MysqlDriver { pool: pool.clone() });
    let table = format!("ed_cancel_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE TABLE `{table}` (id INT)"))
        .execute(&pool)
        .await
        .unwrap();
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task_driver = driver.clone();
    let query =
        format!("SELECT SLEEP(2) /* ed_cooperative_test */; INSERT INTO `{table}` VALUES (1)");
    let mut task = tokio::spawn(async move {
        task_driver
            .run_cancellable_query_in(None, &query, false, receiver, Arc::new(|_| {}))
            .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let active: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM information_schema.processlist WHERE INFO LIKE '%ed_cooperative_test%' AND ID <> CONNECTION_ID()")
                .fetch_one(&pool).await.unwrap();
            if active > 0 { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("query starts");
    sender.send(true).unwrap();
    assert!(tokio::time::timeout(Duration::from_millis(100), &mut task)
        .await
        .is_err());
    let result = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap();
    assert!(
        matches!(result, Err(error) if error.to_string().contains("before the next statement"))
    );
    let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM `{table}`"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    let (_sender, receiver) = tokio::sync::watch::channel(false);
    let read_only = driver
        .run_cancellable_query_in(
            None,
            &format!("INSERT INTO `{table}` VALUES (2)"),
            true,
            receiver,
            Arc::new(|_| {}),
        )
        .await;
    assert!(read_only.is_err());
    let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM `{table}`"))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    sqlx::query(&format!("DROP TABLE `{table}`"))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires a disposable MySQL database in TOOLSQL_TEST_MYSQL_URI"]
async fn stop_during_the_last_statement_reports_its_actual_success() {
    let uri = std::env::var("TOOLSQL_TEST_MYSQL_URI").expect("test MySQL URI");
    let pool = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(3)
        .connect(&uri)
        .await
        .unwrap();
    let driver = Arc::new(MysqlDriver { pool: pool.clone() });
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move {
        driver
            .run_cancellable_query_in(
                None,
                "SELECT SLEEP(1) /* ed_last_test */",
                false,
                receiver,
                Arc::new(|_| {}),
            )
            .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let active: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM information_schema.processlist WHERE INFO LIKE '%ed_last_test%' AND ID <> CONNECTION_ID()")
                .fetch_one(&pool).await.unwrap();
            if active > 0 { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("query starts");
    sender.send(true).unwrap();
    assert!(tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap()
        .is_ok());
}

#[tokio::test]
#[ignore = "requires a disposable MySQL database in TOOLSQL_TEST_MYSQL_URI"]
async fn stop_while_waiting_for_pool_never_runs_the_query() {
    let uri = std::env::var("TOOLSQL_TEST_MYSQL_URI").expect("test MySQL URI");
    let pool = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(1)
        .connect(&uri)
        .await
        .unwrap();
    let held = pool.acquire().await.unwrap();
    let driver = MysqlDriver { pool };
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move {
        driver
            .run_cancellable_query_in(None, "SELECT 1", false, receiver, Arc::new(|_| {}))
            .await
    });
    sender.send(true).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(3), task)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(result, Err(error) if error.to_string().contains("before execution")));
    drop(held);
}
