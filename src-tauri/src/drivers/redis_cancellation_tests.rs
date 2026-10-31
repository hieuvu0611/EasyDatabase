#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::{supports, wait_for_unblock};
    use std::time::Duration;

    #[test]
    fn only_offers_stop_for_supported_blocking_commands() {
        assert!(supports("brpop jobs 0"));
        assert!(supports("XREAD COUNT 1 BLOCK 0 STREAMS jobs $"));
        assert!(!supports("XREAD STREAMS jobs BLOCK"));
        assert!(!supports("EVAL 'return 1' 0"));
        assert!(!supports("SELECT 1"));
    }

    #[tokio::test]
    async fn a_stalled_stop_request_times_out_as_uncertain() {
        let error = wait_for_unblock(std::future::pending(), Duration::from_millis(20))
            .await
            .unwrap_err();
        assert!(error.uncertain);
        assert!(error.message.to_string().contains("timed out"));
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod live_tests {
    use super::*;

    async fn test_driver() -> Arc<RedisDriver> {
        let url = std::env::var("QUERY_CANCEL_TEST_REDIS_URL").expect("isolated Redis URL");
        let client = redis::Client::open(url).unwrap();
        let manager = super::super::RedisConnection::connect(&client).await.unwrap();
        Arc::new(RedisDriver::new(client, manager).await)
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn stop_is_unavailable_when_the_client_cannot_be_identified() {
        use crate::drivers::Driver;
        let driver = test_driver().await;
        *driver.cancellation_identity.write().unwrap() = Err("unavailable".into());
        assert!(!driver.supports_query_cancellation("BLPOP missing 0", false));
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn renamed_client_can_stop_a_blocking_command() {
        use crate::drivers::Driver;
        let driver = test_driver().await;
        driver.run_query("CLIENT SETNAME myclient").await.unwrap();
        assert!(driver.supports_query_cancellation("BLPOP missing 0", false));
        let (sender, receiver) = watch::channel(false);
        let task_driver = driver.clone();
        let task = tokio::spawn(async move {
            run(&task_driver, Some("2"), "BLPOP renamed_client_test 0", receiver,
                Arc::new(|error| panic!("unexpected stop error: {error}"))).await
        });
        blocked_client(&driver).await;
        sender.send_replace(true);
        let error = tokio::time::timeout(Duration::from_secs(5), task)
            .await.unwrap().unwrap().err().unwrap();
        assert!(error.to_string().contains("Stop requested"));
        let mut conn = driver.manager.lock().await;
        let name: Option<String> = redis::cmd("CLIENT").arg("GETNAME")
            .query_async(&mut *conn).await.unwrap();
        assert_eq!(name.as_deref(), Some("myclient"));
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn queued_client_rename_disables_cancellation() {
        use crate::drivers::Driver;
        let driver = test_driver().await;
        driver.run_query("MULTI").await.unwrap();
        driver.run_query("CLIENT SETNAME queued_name").await.unwrap();
        assert!(!driver.supports_query_cancellation("BLPOP missing 0", false));
        driver.run_query("EXEC").await.unwrap();
        assert!(!driver.supports_query_cancellation("BLPOP missing 0", false));
        let (_sender, receiver) = watch::channel(false);
        let error = run(&driver, None, "BLPOP missing 0", receiver, Arc::new(|_| {}))
            .await.err().unwrap();
        assert!(error.to_string().contains("cancellation is unavailable"));
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn quarantined_connection_rejects_a_waiting_command() {
        use crate::drivers::Driver;
        let driver = test_driver().await;
        let held = driver.manager.lock().await;
        let waiting_driver = driver.clone();
        let waiting = tokio::spawn(async move { waiting_driver.run_query("PING").await });
        tokio::task::yield_now().await;
        driver
            .cancellation_quarantined
            .store(true, Ordering::Release);
        drop(held);
        let error = waiting.await.unwrap().err().unwrap();
        assert!(error.to_string().contains("Disconnect and reconnect"));
        assert!(driver.run_query("PING").await.is_err());
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn stalled_unblock_response_closes_the_execution_connection() {
        check_unblock_response_failure(true).await;
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn lost_unblock_response_closes_the_execution_connection() {
        check_unblock_response_failure(false).await;
    }

    async fn check_unblock_response_failure(stall: bool) {
        use crate::drivers::Driver;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let url = std::env::var("QUERY_CANCEL_TEST_REDIS_URL").unwrap();
        let real_client = redis::Client::open(url).unwrap();
        let address = match &real_client.get_connection_info().addr {
            redis::ConnectionAddr::Tcp(host, port) => format!("{host}:{port}"),
            _ => panic!("test requires a TCP Redis connection"),
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_address = listener.local_addr().unwrap();
        let proxy = tokio::spawn(async move {
            loop {
                let (mut client, _) = listener.accept().await.unwrap();
                let address = address.clone();
                tokio::spawn(async move {
                    let mut server = tokio::net::TcpStream::connect(address).await.unwrap();
                    let (mut upstream, mut downstream) = ([0u8; 4096], [0u8; 4096]);
                    let mut request = Vec::new();
                    loop {
                        tokio::select! {
                            result = client.read(&mut upstream) => {
                                let count = result.unwrap();
                                if count == 0 { break; }
                                request.extend_from_slice(&upstream[..count]);
                                if request.windows(7).any(|bytes| bytes.eq_ignore_ascii_case(b"UNBLOCK")) {
                                    if stall { std::future::pending::<()>().await; }
                                    break;
                                }
                                server.write_all(&upstream[..count]).await.unwrap();
                            }
                            result = server.read(&mut downstream) => {
                                let count = result.unwrap();
                                if count == 0 || client.write_all(&downstream[..count]).await.is_err() { break; }
                            }
                        }
                    }
                });
            }
        });
        let proxy_client = redis::Client::open(format!("redis://{proxy_address}/")).unwrap();
        let manager = super::super::RedisConnection::connect(&real_client).await.unwrap();
        let driver = Arc::new(RedisDriver::new(proxy_client, manager).await);
        let (sender, receiver) = watch::channel(false);
        let running_driver = driver.clone();
        let running = tokio::spawn(async move {
            run(
                &running_driver,
                Some("2"),
                "BLPOP lost_response_test 0",
                receiver,
                Arc::new(|_| {}),
            )
            .await
        });
        let client_id = blocked_client(&driver).await;
        sender.send(true).unwrap();
        let error = tokio::time::timeout(Duration::from_secs(8), running)
            .await
            .unwrap()
            .unwrap()
            .err()
            .expect("stop must fail when the response is lost");
        assert!(error.to_string().contains("Could not confirm"), "{error}");
        assert!(driver.cancellation_quarantined.load(Ordering::Acquire));
        assert!(driver.run_query("PING").await.is_err());
        let mut admin = real_client.get_async_connection().await.unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let clients: String = redis::cmd("CLIENT").arg("LIST").arg("ID").arg(client_id).query_async(&mut admin).await.unwrap();
                if clients.is_empty() { break; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }).await.expect("execution connection remained open");
        proxy.abort();
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn cancellation_while_waiting_for_the_connection_does_not_execute() {
        let driver = test_driver().await;
        let held = driver.manager.lock().await;
        let (sender, receiver) = watch::channel(false);
        let task_driver = driver.clone();
        let task = tokio::spawn(async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_waiting_test 0",
                receiver,
                Arc::new(|_| {}),
            )
            .await
        });
        sender.send(true).unwrap();
        let error = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap()
            .err()
            .unwrap();
        assert!(error.to_string().contains("before execution"));
        let mut monitor = driver.client.get_async_connection().await.unwrap();
        let clients: String = redis::cmd("CLIENT")
            .arg("LIST")
            .query_async(&mut monitor)
            .await
            .unwrap();
        assert!(!clients
            .lines()
            .any(|line| line.contains("cmd=blpop") && line.contains("db=2")));
        drop(held);
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn cancellation_during_select_keeps_database_tracking_consistent() {
        let driver = test_driver().await;
        let mut control = driver.client.get_async_connection().await.unwrap();
        redis::cmd("CLIENT")
            .arg("PAUSE")
            .arg(600)
            .arg("ALL")
            .query_async::<_, ()>(&mut control)
            .await
            .unwrap();
        let (sender, receiver) = watch::channel(false);
        let task_driver = driver.clone();
        let task = tokio::spawn(async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_select_test 0",
                receiver,
                Arc::new(|_| {}),
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if driver.manager.try_lock().is_err() {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        sender.send(true).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(3), task)
            .await
            .unwrap()
            .unwrap();
        assert!(result.is_err());
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert_eq!(
            driver
                .current_conn_db
                .load(std::sync::atomic::Ordering::Relaxed),
            2
        );
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn dropping_caller_during_select_keeps_the_real_and_tracked_database_consistent() {
        use crate::drivers::Driver;
        use crate::query_cancellation::{run_managed, QueryCancellations};
        let driver = test_driver().await;
        let mut control = driver.client.get_async_connection().await.unwrap();
        redis::cmd("CLIENT")
            .arg("PAUSE")
            .arg(600)
            .arg("ALL")
            .query_async::<_, ()>(&mut control)
            .await
            .unwrap();
        let registry = QueryCancellations::default();
        let (registration, receiver, sender) = registry.register("selection").unwrap();
        let task_driver = driver.clone();
        let task = tokio::spawn(run_managed(registration, sender, async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_select_abort_test 0",
                receiver,
                Arc::new(|_| {}),
            )
            .await
        }));
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if driver.manager.try_lock().is_err() {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        task.abort();
        assert!(task.await.is_err());
        tokio::time::timeout(Duration::from_secs(3), async {
            while registry.cancel("selection") {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            driver
                .current_conn_db
                .load(std::sync::atomic::Ordering::Relaxed),
            2
        );
        let (id, _, _) = driver.cancellation_identity.read().unwrap().clone().unwrap();
        let clients: String = redis::cmd("CLIENT")
            .arg("LIST")
            .arg("ID")
            .arg(id)
            .query_async(&mut control)
            .await
            .unwrap();
        assert!(clients.split_whitespace().any(|part| part == "db=2"));
        tokio::time::timeout(Duration::from_secs(3), driver.ping())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            driver
                .current_conn_db
                .load(std::sync::atomic::Ordering::Relaxed),
            0
        );
        let clients: String = redis::cmd("CLIENT")
            .arg("LIST")
            .arg("ID")
            .arg(id)
            .query_async(&mut control)
            .await
            .unwrap();
        assert!(clients.split_whitespace().any(|part| part == "db=0"));
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn denied_unblock_reports_error_and_can_be_retried() {
        let url = std::env::var("QUERY_CANCEL_TEST_REDIS_URL").expect("isolated Redis URL");
        let admin = redis::Client::open(url.clone()).unwrap();
        let mut admin_conn = admin.get_async_connection().await.unwrap();
        redis::cmd("ACL")
            .arg("SETUSER")
            .arg("toolsql_cancel_test")
            .arg("reset")
            .arg("on")
            .arg(">test-only-password")
            .arg("~*")
            .arg("+@all")
            .arg("-client|unblock")
            .query_async::<_, ()>(&mut admin_conn)
            .await
            .unwrap();
        let restricted_url = url.replacen(
            "redis://",
            "redis://toolsql_cancel_test:test-only-password@",
            1,
        );
        let client = redis::Client::open(restricted_url).unwrap();
        let manager = super::super::RedisConnection::connect(&client).await.unwrap();
        let driver = Arc::new(RedisDriver::new(client, manager).await);
        let (sender, receiver) = watch::channel(false);
        let (error_sender, mut errors) = tokio::sync::mpsc::unbounded_channel();
        let task_driver = driver.clone();
        let task = tokio::spawn(async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_permission_test 0",
                receiver,
                Arc::new(move |error| {
                    error_sender.send(error).unwrap();
                }),
            )
            .await
        });
        blocked_client(&driver).await;
        sender.send_replace(true);
        let error = tokio::time::timeout(Duration::from_secs(5), errors.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(error.contains("NOPERM"), "{error}");
        assert!(!task.is_finished());
        redis::cmd("ACL")
            .arg("SETUSER")
            .arg("toolsql_cancel_test")
            .arg("+client|unblock")
            .query_async::<_, ()>(&mut admin_conn)
            .await
            .unwrap();
        sender.send_replace(true);
        let result = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        assert!(result.err().unwrap().to_string().contains("Stop requested"));
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn reconnect_refreshes_identity_and_stops_blocking_command() {
        use crate::drivers::Driver;
        let driver = test_driver().await;
        let (old_id, _, _) = driver.cancellation_identity.read().unwrap().clone().unwrap();
        let mut admin = driver.client.get_async_connection().await.unwrap();
        redis::cmd("CLIENT")
            .arg("KILL")
            .arg("ID")
            .arg(old_id)
            .query_async::<_, u64>(&mut admin)
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                if driver.ping().await.is_ok() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap();
        assert!(driver.supports_query_cancellation("BLPOP cancel_reconnect_test 0", false));
        let (sender, receiver) = watch::channel(false);
        let task_driver = driver.clone();
        let task = tokio::spawn(async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_reconnect_test 0",
                receiver,
                Arc::new(|error| panic!("unexpected stop error: {error}")),
            )
            .await
        });
        let current_id = blocked_client(&driver).await;
        assert_ne!(old_id, current_id);
        assert_eq!(driver.cancellation_identity.read().unwrap().as_ref().unwrap().0, current_id);
        sender.send_replace(true);
        let error = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap()
            .err()
            .unwrap();
        assert!(error.to_string().contains("Stop requested"));
        driver.ping().await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn abandoned_command_retries_after_unblock_permission_is_restored() {
        use crate::drivers::Driver;
        use crate::query_cancellation::{run_managed, QueryCancellations};
        let url = std::env::var("QUERY_CANCEL_TEST_REDIS_URL").expect("isolated Redis URL");
        let admin = redis::Client::open(url.clone()).unwrap();
        let mut admin_conn = admin.get_async_connection().await.unwrap();
        redis::cmd("ACL")
            .arg("SETUSER")
            .arg("toolsql_cancel_abort_test")
            .arg("reset")
            .arg("on")
            .arg(">test-only-password")
            .arg("~*")
            .arg("+@all")
            .arg("-client|unblock")
            .query_async::<_, ()>(&mut admin_conn)
            .await
            .unwrap();
        let restricted_url = url.replacen(
            "redis://",
            "redis://toolsql_cancel_abort_test:test-only-password@",
            1,
        );
        let client = redis::Client::open(restricted_url).unwrap();
        let manager = super::super::RedisConnection::connect(&client).await.unwrap();
        let driver = Arc::new(RedisDriver::new(client, manager).await);
        let registry = QueryCancellations::default();
        let (registration, receiver, sender) = registry.register("abandoned").unwrap();
        let (error_sender, mut errors) = tokio::sync::mpsc::unbounded_channel();
        let task_driver = driver.clone();
        let task = tokio::spawn(run_managed(registration, sender, async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_abort_permission_test 0",
                receiver,
                Arc::new(move |error| {
                    error_sender.send(error).unwrap();
                }),
            )
            .await
        }));
        blocked_client(&driver).await;
        task.abort();
        assert!(task.await.is_err());
        let error = tokio::time::timeout(Duration::from_secs(5), errors.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(error.contains("NOPERM"), "{error}");
        assert!(
            tokio::time::timeout(Duration::from_millis(100), driver.ping())
                .await
                .is_err()
        );
        redis::cmd("ACL")
            .arg("SETUSER")
            .arg("toolsql_cancel_abort_test")
            .arg("+client|unblock")
            .query_async::<_, ()>(&mut admin_conn)
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(6), driver.ping())
            .await
            .unwrap()
            .unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            while registry.cancel("abandoned") {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }

    async fn blocked_client(driver: &RedisDriver) -> u64 {
        let mut monitor = driver.client.get_async_connection().await.unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let list: String = redis::cmd("CLIENT")
                    .arg("LIST")
                    .query_async(&mut monitor)
                    .await
                    .unwrap();
                if let Some(id) = list
                    .lines()
                    .find(|line| line.contains("cmd=blpop") && line.contains("db=2"))
                    .and_then(|line| {
                        line.split_whitespace()
                            .find_map(|part| part.strip_prefix("id="))
                    })
                    .and_then(|id| id.parse().ok())
                {
                    break id;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("blocking Redis command did not start")
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn unblock_targets_only_the_verified_server_and_releases_shared_connection() {
        use crate::drivers::Driver;
        let driver = test_driver().await;
        let (sender, receiver) = watch::channel(false);
        let task_driver = driver.clone();
        let task = tokio::spawn(async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_test_missing 0",
                receiver,
                Arc::new(|_| {}),
            )
            .await
        });
        let id = blocked_client(&driver).await;
        assert!(
            tokio::time::timeout(Duration::from_millis(100), driver.ping())
                .await
                .is_err()
        );
        let wrong_server = unblock(&driver, id, "not-the-server", "wrong-client")
            .await
            .err()
            .unwrap();
        assert!(wrong_server.message.to_string().contains("server changed"));
        let mut control = driver.client.get_async_connection().await.unwrap();
        let run_id = server_run_id(&mut control).await.unwrap();
        let wrong_client = unblock(&driver, id, &run_id, "wrong-client")
            .await
            .err()
            .unwrap();
        assert!(wrong_client
            .message
            .to_string()
            .contains("client identity changed"));
        assert!(!task.is_finished());
        sender.send(true).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        let error = result.err().expect("command should be stopped");
        assert!(error.to_string().contains("Stop requested"), "{error}");
        tokio::time::timeout(Duration::from_secs(1), driver.ping())
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn blocking_command_stays_inside_an_existing_transaction() {
        use crate::drivers::Driver;
        let driver = test_driver().await;
        driver
            .run_query_in(Some("2"), "DEL cancel_transaction_test")
            .await
            .unwrap();
        driver
            .run_query_in(Some("2"), "LPUSH cancel_transaction_test value")
            .await
            .unwrap();
        driver.run_query_in(Some("2"), "MULTI").await.unwrap();
        let (_sender, receiver) = watch::channel(false);
        let queued = run(
            &driver,
            Some("2"),
            "BLPOP cancel_transaction_test 0",
            receiver,
            Arc::new(|_| {}),
        )
        .await
        .unwrap();
        assert_eq!(queued.rows, vec![vec![serde_json::json!("QUEUED")]]);
        driver.run_query_in(Some("2"), "DISCARD").await.unwrap();
        let values = driver
            .run_query_in(Some("2"), "LLEN cancel_transaction_test")
            .await
            .unwrap();
        assert_eq!(values.rows, vec![vec![serde_json::json!(1)]]);
        driver
            .run_query_in(Some("2"), "DEL cancel_transaction_test")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn dropping_the_caller_stops_the_blocked_command_without_affecting_the_next_one() {
        use crate::drivers::Driver;
        use crate::query_cancellation::{run_managed, QueryCancellations};
        let driver = test_driver().await;
        let registry = QueryCancellations::default();
        let (registration, receiver, sender) = registry.register("first").unwrap();
        let task_driver = driver.clone();
        let task = tokio::spawn(run_managed(registration, sender, async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_test_missing 0",
                receiver,
                Arc::new(|_| {}),
            )
            .await
        }));
        blocked_client(&driver).await;
        task.abort();
        assert!(task.await.is_err());
        tokio::time::timeout(Duration::from_secs(5), driver.ping())
            .await
            .unwrap()
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while registry.cancel("first") {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();

        let (registration, receiver, sender) = registry.register("second").unwrap();
        let next_driver = driver.clone();
        let next = tokio::spawn(run_managed(registration, sender, async move {
            run(
                &next_driver,
                Some("2"),
                "BLPOP cancel_test_next 0",
                receiver,
                Arc::new(|_| {}),
            )
            .await
        }));
        blocked_client(&driver).await;
        tokio::time::sleep(Duration::from_millis(1200)).await;
        assert!(
            !next.is_finished(),
            "cleanup for the first command affected the next command"
        );
        assert!(registry.cancel("second"));
        let result = tokio::time::timeout(Duration::from_secs(5), next)
            .await
            .unwrap()
            .unwrap();
        assert!(result.is_err());
    }

    #[tokio::test]
    #[ignore = "requires an isolated Redis server in QUERY_CANCEL_TEST_REDIS_URL"]
    async fn a_blocking_command_can_finish_normally_in_its_selected_database() {
        let driver = test_driver().await;
        let (_sender, receiver) = watch::channel(false);
        let task_driver = driver.clone();
        let task = tokio::spawn(async move {
            run(
                &task_driver,
                Some("2"),
                "BLPOP cancel_test_delivery 0",
                receiver,
                Arc::new(|_| {}),
            )
            .await
        });
        blocked_client(&driver).await;
        let mut producer = driver.client.get_async_connection().await.unwrap();
        redis::cmd("SELECT")
            .arg(2)
            .query_async::<_, ()>(&mut producer)
            .await
            .unwrap();
        redis::cmd("LPUSH")
            .arg("cancel_test_delivery")
            .arg("value")
            .query_async::<_, u64>(&mut producer)
            .await
            .unwrap();
        let result = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(
            result.rows,
            vec![vec![
                serde_json::json!("cancel_test_delivery"),
                serde_json::json!("value")
            ]]
        );
    }
}
