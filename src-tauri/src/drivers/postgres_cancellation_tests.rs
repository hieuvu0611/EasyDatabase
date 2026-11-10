#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::PostgresDriver;
use crate::drivers::Driver;
use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::Duration;

#[tokio::test]
async fn cancellation_is_available_for_console_and_read_only_execution() {
    let pool = sqlx::postgres::PgPoolOptions::new()
        .connect_lazy("postgres://localhost/test")
        .unwrap();
    let driver = PostgresDriver {
        pool,
        schema: RwLock::new("public".into()),
        type_cache: RwLock::new(HashMap::new()),
    };
    assert!(driver.supports_query_cancellation("SELECT 1", false));
    assert!(driver.supports_query_cancellation("SELECT 1", true));
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn cancellation_retries_when_first_request_has_no_effect() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let target_url = std::env::var("QUERY_CANCEL_TEST_POOLER_URL").unwrap_or_else(|_| url.clone());
    let options: sqlx::postgres::PgConnectOptions = target_url.parse().unwrap();
    let target = format!("{}:{}", options.get_host(), options.get_port());
    let observer = sqlx::PgPool::connect(&url).await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let requests = Arc::new(AtomicUsize::new(0));
    let observed = requests.clone();
    let proxy = tokio::spawn(async move {
        loop {
            let (mut inbound, _) = listener.accept().await.unwrap();
            let target = target.clone();
            let observed = observed.clone();
            tokio::spawn(async move {
                let mut header = [0u8; 8];
                inbound.read_exact(&mut header).await.unwrap();
                if u32::from_be_bytes(header[4..8].try_into().unwrap()) == 80877102 {
                    let mut remaining = [0u8; 8];
                    inbound.read_exact(&mut remaining).await.unwrap();
                    if observed.fetch_add(1, Ordering::SeqCst) == 0 {
                        return;
                    }
                    let mut outbound = tokio::net::TcpStream::connect(target).await.unwrap();
                    outbound.write_all(&header).await.unwrap();
                    outbound.write_all(&remaining).await.unwrap();
                } else {
                    let mut outbound = tokio::net::TcpStream::connect(target).await.unwrap();
                    outbound.write_all(&header).await.unwrap();
                    tokio::io::copy_bidirectional(&mut inbound, &mut outbound)
                        .await
                        .unwrap();
                }
            });
        }
    });
    let proxy_options = options
        .host("127.0.0.1")
        .port(port)
        .ssl_mode(sqlx::postgres::PgSslMode::Disable);
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect_with(proxy_options)
        .await
        .unwrap();
    let other_pool = pool.clone();
    let driver = PostgresDriver {
        pool,
        schema: RwLock::new("public".into()),
        type_cache: RwLock::new(HashMap::new()),
    };
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move {
        driver
            .run_cancellable_query_in(
                None,
                "SELECT pg_sleep(30) /* retry_cancel */",
                false,
                receiver,
                Arc::new(|error| panic!("{error}")),
            )
            .await
    });
    let other = tokio::spawn(async move {
        sqlx::query("SELECT pg_sleep(3) /* retry_other_client */")
            .execute(&other_pool)
            .await
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let active: i64 = sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity WHERE (query LIKE '%retry_cancel%' OR query LIKE '%retry_other_client%') AND pid <> pg_backend_pid() AND state = 'active'").fetch_one(&observer).await.unwrap();
            if active == 2 { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("query starts");
    sender.send(true).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("query stops")
        .unwrap();
    assert!(matches!(result, Err(error) if error.to_string().contains("Stop requested")));
    assert!(requests.load(Ordering::SeqCst) >= 2);
    tokio::time::timeout(Duration::from_secs(5), other)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    proxy.abort();
}

#[tokio::test]
#[ignore = "requires transaction-pooled QUERY_CANCEL_TEST_POOLER_URL and direct QUERY_CANCEL_TEST_DATABASE_URL"]
async fn transaction_pooling_does_not_cancel_another_client() {
    let pooler_url = std::env::var("QUERY_CANCEL_TEST_POOLER_URL").unwrap();
    let direct_url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").unwrap();
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(5)
        .connect(&pooler_url)
        .await
        .unwrap();
    let observer = sqlx::PgPool::connect(&direct_url).await.unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: RwLock::new("public".into()),
        type_cache: RwLock::new(HashMap::new()),
    };
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let first = tokio::spawn(async move {
        driver
            .run_cancellable_query_in(
                None,
                "SELECT pg_sleep(30) /* pr13_target */; CREATE TABLE pr13_must_not_run (id int)",
                false,
                receiver,
                Arc::new(|_| {}),
            )
            .await
    });
    let other_pool = pool.clone();
    let second = tokio::spawn(async move {
        sqlx::query("SELECT pg_sleep(5) /* pr13_other_client */")
            .execute(&other_pool)
            .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let active: i64 = sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND (query LIKE '%pr13_target%' OR query LIKE '%pr13_other_client%')")
                .fetch_one(&observer).await.unwrap();
            if active == 2 { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("both clients did not start");
    sender.send(true).unwrap();
    assert!(tokio::time::timeout(Duration::from_secs(10), first)
        .await
        .unwrap()
        .unwrap()
        .is_err());
    tokio::time::timeout(Duration::from_secs(10), second)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let table: Option<String> =
        sqlx::query_scalar("SELECT to_regclass('public.pr13_must_not_run')::text")
            .fetch_one(&observer)
            .await
            .unwrap();
    assert!(table.is_none());
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn cancellation_interrupts_server_and_does_not_run_later_statement() {
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await
        .unwrap();
    let driver = Arc::new(PostgresDriver {
        pool: pool.clone(),
        schema: RwLock::new("public".to_string()),
        type_cache: RwLock::new(HashMap::new()),
    });
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move {
        driver
            .run_cancellable_query_in(
                None,
                "SELECT pg_sleep(30); CREATE TABLE cancellation_must_not_exist (id int)",
                false,
                receiver,
                Arc::new(|_| {}),
            )
            .await
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let active: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid() AND state = 'active')")
                .fetch_one(&pool).await.unwrap();
            if active { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("query did not start");
    sender.send(true).unwrap();
    let error = tokio::time::timeout(Duration::from_secs(10), task)
        .await
        .unwrap()
        .unwrap()
        .err()
        .expect("query should be cancelled");
    assert!(error.to_string().contains("Stop requested"), "{error}");
    let table: Option<String> =
        sqlx::query_scalar("SELECT to_regclass('public.cancellation_must_not_exist')::text")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(table.is_none());
    let value: i32 = sqlx::query_scalar("SELECT 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(value, 1);
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn cancellation_preserves_prior_commits_and_skips_later_statements() {
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(3)
        .connect(&url)
        .await
        .unwrap();
    let table = format!("ed_cancel_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE TABLE \"{table}\" (id int)"))
        .execute(&pool)
        .await
        .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: RwLock::new("public".to_owned()),
        type_cache: RwLock::new(HashMap::new()),
    };
    let script = format!("INSERT INTO \"{table}\" VALUES (1); SELECT pg_sleep(30) /* ed_prior_commit_test */; INSERT INTO \"{table}\" VALUES (2)");
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move {
        driver
            .run_cancellable_query_in(None, &script, false, receiver, Arc::new(|_| {}))
            .await
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let active: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%ed_prior_commit_test%' AND pid <> pg_backend_pid() AND state = 'active')")
                .fetch_one(&pool).await.unwrap();
            if active { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("second statement did not start");
    sender.send(true).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(10), task)
        .await
        .unwrap()
        .unwrap();
    assert!(
        matches!(result, Err(error) if error.to_string().contains("earlier statements may already have completed"))
    );
    let ids: Vec<i32> = sqlx::query_scalar(&format!("SELECT id FROM \"{table}\" ORDER BY id"))
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(ids, vec![1]);
    sqlx::query(&format!("DROP TABLE \"{table}\""))
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn cancellation_while_waiting_for_pool_does_not_execute() {
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let held = pool.acquire().await.unwrap();
    let driver = PostgresDriver {
        pool,
        schema: RwLock::new("public".to_string()),
        type_cache: RwLock::new(HashMap::new()),
    };
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move {
        driver
            .run_cancellable_query_in(None, "SELECT 1", true, receiver, Arc::new(|_| {}))
            .await
    });
    sender.send(true).unwrap();
    let error = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap()
        .err()
        .expect("query should be cancelled");
    assert!(error.to_string().contains("before execution"));
    drop(held);
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn completed_query_preserves_its_session_for_next_query() {
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let driver = PostgresDriver {
        pool,
        schema: RwLock::new("public".to_string()),
        type_cache: RwLock::new(HashMap::new()),
    };
    driver
        .run_query("CREATE TEMP TABLE cancellation_session_test (id int)")
        .await
        .unwrap();
    let (_sender, receiver) = tokio::sync::watch::channel(false);
    driver
        .run_cancellable_query_in(None, "SELECT 1", true, receiver, Arc::new(|_| {}))
        .await
        .unwrap();
    let result = driver
        .run_query("SELECT count(*) AS n FROM cancellation_session_test")
        .await
        .unwrap();
    assert_eq!(result.rows.len(), 1);
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn cancellable_read_only_query_rejects_writes_hidden_in_a_function() {
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: RwLock::new("public".into()),
        type_cache: RwLock::new(HashMap::new()),
    };
    let table = format!("cancel_read_only_test_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE TABLE {table} (id int)"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(&format!("CREATE FUNCTION pg_temp.cancel_write_test() RETURNS int LANGUAGE plpgsql AS $$ BEGIN INSERT INTO {table} VALUES (1); RETURN 1; END $$")).execute(&pool).await.unwrap();
    let (_sender, receiver) = tokio::sync::watch::channel(false);
    let result = driver
        .run_cancellable_query_in(
            None,
            "SELECT pg_temp.cancel_write_test()",
            true,
            receiver,
            Arc::new(|_| {}),
        )
        .await;
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query(&format!("DROP TABLE {table}"))
        .execute(&pool)
        .await
        .unwrap();
    assert!(result.is_err(), "read-only execution must reject writes");
    assert_eq!(count, 0);
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn cancellation_interrupts_a_read_only_transaction() {
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await
        .unwrap();
    let driver = PostgresDriver {
        pool: pool.clone(),
        schema: RwLock::new("public".into()),
        type_cache: RwLock::new(HashMap::new()),
    };
    let (sender, receiver) = tokio::sync::watch::channel(false);
    let task = tokio::spawn(async move {
        driver
            .run_cancellable_query_in(
                None,
                "SELECT pg_sleep(30)",
                true,
                receiver,
                Arc::new(|_| {}),
            )
            .await
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let active: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid() AND state = 'active' AND xact_start IS NOT NULL)").fetch_one(&pool).await.unwrap();
            if active { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("read-only query did not start");
    sender.send(true).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(10), task)
        .await
        .unwrap()
        .unwrap();
    assert!(result.is_err());
    let value: i32 = sqlx::query_scalar("SELECT 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(value, 1);
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn dropping_the_caller_stops_the_query_without_cancelling_the_next_query() {
    use crate::query_cancellation::{run_managed, QueryCancellations};
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await
        .unwrap();
    let driver = Arc::new(PostgresDriver {
        pool: pool.clone(),
        schema: RwLock::new("public".into()),
        type_cache: RwLock::new(HashMap::new()),
    });
    let registry = QueryCancellations::default();
    let (registration, receiver, sender) = registry.register("abandoned-pg").unwrap();
    let task_driver = driver.clone();
    let task = tokio::spawn(run_managed(registration, sender, async move {
        task_driver
            .run_cancellable_query_in(
                None,
                "SELECT pg_sleep(30)",
                true,
                receiver,
                Arc::new(|_| {}),
            )
            .await
    }));
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let active: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid() AND state = 'active')").fetch_one(&pool).await.unwrap();
            if active { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("query did not start");
    task.abort();
    assert!(task.await.is_err());
    tokio::time::timeout(Duration::from_secs(10), async {
        while registry.cancel("abandoned-pg") {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let active: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid() AND state = 'active')").fetch_one(&pool).await.unwrap();
    assert!(!active);
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        driver.run_query("SELECT pg_sleep(2)"),
    )
    .await
    .unwrap();
    assert!(result.is_ok());
}

#[tokio::test]
#[ignore = "requires an isolated PostgreSQL database in QUERY_CANCEL_TEST_DATABASE_URL"]
async fn missing_cancellation_key_reports_failure_without_hiding_query_result() {
    let url = std::env::var("QUERY_CANCEL_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let mut conn = pool.acquire().await.unwrap();
    let (sender, mut receiver) = tokio::sync::watch::channel(false);
    let (error_sender, mut errors) = tokio::sync::mpsc::unbounded_channel();
    let task = tokio::spawn(async move {
        let report: Arc<dyn Fn(String) + Send + Sync> = Arc::new(move |error| {
            error_sender.send(error).unwrap();
        });
        super::run_cancellable_statements(
            &mut conn,
            vec!["SELECT pg_sleep(1)".into()],
            &mut receiver,
            None,
            &report,
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    sender.send(true).unwrap();
    let error = tokio::time::timeout(Duration::from_secs(3), errors.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(error.contains("did not provide a cancellation key"));
    let (result, attempted) = tokio::time::timeout(Duration::from_secs(3), task)
        .await
        .unwrap()
        .unwrap();
    assert!(attempted);
    assert!(result.is_ok());
}
