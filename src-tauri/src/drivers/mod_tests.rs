use super::*;

struct HiddenTableDriver;

#[test]
fn redis_tls_requests_are_refused_instead_of_downgraded() {
    let plain = ConnectionConfig {
        db_type: "redis".into(),
        ..Default::default()
    };
    assert!(ensure_redis_tls_supported(&plain).is_ok());
    let by_uri = ConnectionConfig {
        connection_string: "rediss://cache:6380/0".into(),
        ..plain.clone()
    };
    assert!(ensure_redis_tls_supported(&by_uri).is_err());
    let upper = ConnectionConfig {
        connection_string: "REDISS://cache:6380/0".into(),
        ..plain.clone()
    };
    assert!(ensure_redis_tls_supported(&upper).is_err());
    let by_flag = ConnectionConfig {
        ssl: Some(crate::model::SslConfig {
            enabled: true,
            mode: "require".into(),
            ca_cert_path: None,
            client_cert_path: None,
            client_key_path: None,
            skip_verify: false,
        }),
        ..plain
    };
    assert!(ensure_redis_tls_supported(&by_flag).is_err());
}
#[async_trait]
impl Driver for HiddenTableDriver {
    async fn ping(&self) -> Result<(), AppError> {
        unimplemented!()
    }
    async fn list_databases(&self) -> Result<Vec<String>, AppError> {
        unimplemented!()
    }
    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
        unimplemented!()
    }
    async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
        unimplemented!()
    }
    async fn describe_table(&self, _table: &str) -> Result<Vec<ColumnInfo>, AppError> {
        Ok(vec![])
    }
    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
        unimplemented!()
    }
    async fn get_refactor_preview(
        &self,
        _table: &str,
        _column: Option<&str>,
        _new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        unimplemented!()
    }
    async fn list_indexes(&self, _table: &str) -> Result<Vec<IndexInfo>, AppError> {
        unimplemented!()
    }
    async fn count_rows(&self, _table: &str) -> Result<u64, AppError> {
        unimplemented!()
    }
    async fn run_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
        unimplemented!()
    }
}

#[tokio::test]
async fn comparison_rejects_inaccessible_or_missing_table_metadata() {
    let result = HiddenTableDriver
        .fetch_table_for_compare("hidden", &["id".into()], 100)
        .await;
    assert!(
        result.is_err(),
        "empty metadata must not be interpreted as an empty table"
    );
}

#[tokio::test]
#[ignore = "requires a PostgreSQL fixture with a restricted review_limited user"]
async fn comparison_rejects_postgres_table_hidden_by_permissions() {
    let url = std::env::var("REVIEW_RESTRICTED_POSTGRES_URL")
        .expect("REVIEW_RESTRICTED_POSTGRES_URL must point to the isolated fixture");
    let driver = postgres::PostgresDriver {
        pool: sqlx::PgPool::connect(&url)
            .await
            .expect("connect to fixture"),
        schema: std::sync::RwLock::new("public".into()),
        type_cache: std::sync::RwLock::new(std::collections::HashMap::new()),
    };
    assert!(driver
        .describe_table("review_hidden")
        .await
        .unwrap()
        .is_empty());
    let result = driver
        .fetch_table_for_compare("review_hidden", &["id".into()], 100)
        .await;
    assert!(
        result.is_err(),
        "restricted source must not become an empty result"
    );
}

#[tokio::test]
async fn connect_rejects_unknown_engine() {
    let cfg = ConnectionConfig {
        id: "x".into(),
        name: "x".into(),
        db_type: "sqlite".into(),
        host: String::new(),
        port: 0,
        database: String::new(),
        username: String::new(),
        password: String::new(),
        connection_string: String::new(),
        ssh_tunnel: None,
        ssl: None,
        advanced: None,
        schema_filter: None,
        group: None,
    };
    let err = match connect(&cfg).await {
        Ok(_) => panic!("expected unknown engine to be rejected"),
        Err(e) => e,
    };
    assert!(err.0.contains("Unsupported db type"));
}

#[test]
fn test_strip_leading_comments() {
    let sql = "-- single line comment\nSELECT * FROM users;";
    assert_eq!(strip_leading_comments(sql), "SELECT * FROM users;");

    let sql2 = "/* multi-line\ncomment */ SELECT 1;";
    assert_eq!(strip_leading_comments(sql2), "SELECT 1;");

    let sql3 = "-- first\n/* second */\n-- third\nUPDATE x SET a = 1;";
    assert_eq!(strip_leading_comments(sql3), "UPDATE x SET a = 1;");
}

#[test]
fn test_split_sql_statements_basic() {
    let sql = "SELECT 1; SELECT 2;";
    let stmts = split_sql_statements(sql);
    assert_eq!(stmts, vec!["SELECT 1", "SELECT 2"]);
}

#[test]
fn test_split_sql_statements_with_strings_and_comments() {
    let sql = r#"
            BEGIN;
            -- 1. Update match mode
            UPDATE competitions SET match_mode = 'NO;OPPONENT' WHERE slug = 'test;1';
            /* 2. Insert bot */
            INSERT INTO bots (id, name, code) VALUES ('1', "Bot;Name", 'def run(): return "val;";');
            COMMIT;
        "#;
    let stmts = split_sql_statements(sql);
    assert_eq!(stmts.len(), 4);
    assert_eq!(stmts[0], "BEGIN");
    assert!(stmts[1].contains("UPDATE competitions"));
    assert!(stmts[1].contains("'NO;OPPONENT'"));
    assert!(stmts[2].contains("INSERT INTO bots"));
    assert!(stmts[2].contains("'def run(): return \"val;\";'"));
    assert_eq!(stmts[3], "COMMIT");
}

#[test]
fn test_split_sql_statements_dollar_quotes() {
    let sql = r#"
            CREATE FUNCTION test() RETURNS void AS $$
            BEGIN
                SELECT 1;
                UPDATE t SET v = 2;
            END;
            $$ LANGUAGE plpgsql;
            SELECT * FROM test();
        "#;
    let stmts = split_sql_statements(sql);
    assert_eq!(stmts.len(), 2);
    assert!(stmts[0].starts_with("CREATE FUNCTION"));
    assert_eq!(stmts[1], "SELECT * FROM test()");
}

#[test]
fn test_is_select_with_comments_and_returning() {
    let sql = "-- fetch users\nSELECT * FROM users;";
    assert!(is_select(sql));

    let trailing_comment = "SELECT * FROM users;\n-- trailing comment";
    assert_eq!(
        split_sql_statements(trailing_comment),
        vec!["SELECT * FROM users"]
    );
    assert!(is_select(trailing_comment));
    assert!(is_read_only_query("postgres", trailing_comment));

    let step_into = "SELECT 'step into the room'";
    assert!(is_read_only_query("postgres", step_into));
    assert!(is_select(step_into));

    let explain_for_update = "EXPLAIN SELECT * FROM users FOR UPDATE";
    assert!(is_read_only_query("postgres", explain_for_update));
    assert!(is_select(explain_for_update));

    let cte_delete = "WITH d AS (DELETE  FROM t RETURNING *) SELECT * FROM d";
    assert!(!is_read_only_query("postgres", cte_delete));
    assert!(!is_select(cte_delete));

    let update_returning = "UPDATE users SET active = true RETURNING id, name;";
    assert!(!is_select(update_returning));

    let delete_returning = "DELETE FROM users WHERE id = 1 RETURNING *;";
    assert!(!is_select(delete_returning));

    let multi_stmt_injection = "SELECT 1; DROP TABLE users;";
    assert!(!is_select(multi_stmt_injection));
    assert!(!is_read_only_query("postgres", multi_stmt_injection));

    let select_into_newline = "SELECT *\nINTO\nnew_table FROM users;";
    assert!(!is_read_only_query("postgres", select_into_newline));
    assert!(!is_select(select_into_newline));

    let regular_update = "UPDATE users SET active = true WHERE id = 1;";
    assert!(!is_select(regular_update));
}

#[test]
fn rejects_audit_write_statements_disguised_as_reads() {
    assert!(!is_read_only_query(
        "postgres",
        "SELECT * INTO audit_copy FROM users"
    ));
    assert!(!is_read_only_query(
        "mongodb",
        r#"db.users.aggregate([{"$out":"users_copy"}])"#
    ));
    assert!(!is_read_only_query(
        "mongodb",
        r#"db.users.aggregate([{"$merge":{"into":"users_copy"}}])"#
    ));
    assert!(!is_read_only_query("redis", "SET audit_key value"));
}

#[test]
fn select_by_pk_quotes_identifiers_and_escapes_values() {
    use crate::drivers::sql_render::{MysqlRenderer, PgRenderer};
    let pg = render_select_by_pk(
        &PgRenderer,
        "public.users",
        "id",
        &[
            serde_json::json!(1),
            serde_json::json!("x'); DROP TABLE users;--"),
        ],
    );
    assert_eq!(
        pg,
        "SELECT * FROM \"public\".\"users\" WHERE \"id\" IN (1, 'x''); DROP TABLE users;--')"
    );
    let my = render_select_by_pk(&MysqlRenderer, "us`ers", "id", &[serde_json::json!("a\\b")]);
    assert_eq!(my, "SELECT * FROM `us``ers` WHERE `id` IN ('a\\\\b')");
}

#[test]
fn accepts_plain_reads() {
    assert!(is_read_only_query("postgres", "SELECT 1"));
    assert!(is_read_only_query("mongodb", "db.users.find({})"));
    assert!(is_read_only_query("redis", "GET k"));
}

#[test]
fn test_is_read_only_mongo_queries() {
    assert!(is_read_only_query(
        "mongodb",
        r#"db.users.find({"name": "ada"}).sort({"age": -1}).limit(10)"#
    ));
    assert!(is_read_only_query("mongodb", "db.users.countDocuments({})"));
    assert!(is_read_only_query(
        "mongodb",
        r#"db.users.aggregate([{"$match": {"active": true}}])"#
    ));
    assert!(!is_read_only_query(
        "mongodb",
        r#"db.users.insert({"trick": ".find("})"#
    ));
    assert!(!is_read_only_query(
        "mongodb",
        r#"db.users.aggregate([{"$match": {}}, {"$out": "copy"}])"#
    ));
    assert!(!is_read_only_query(
        "mongodb",
        r#"db.users.aggregate([{"$merge": {"into": "copy"}}])"#
    ));
}

#[test]
fn test_apply_server_limit() {
    assert_eq!(
        apply_server_limit("SELECT * FROM users", 5001),
        "SELECT * FROM users\nLIMIT 5001"
    );
    assert_eq!(
        apply_server_limit("SELECT * FROM users LIMIT 10", 5001),
        "SELECT * FROM users LIMIT 10"
    );
    assert_eq!(
        apply_server_limit("SELECT * FROM (SELECT id FROM users LIMIT 5) AS sub", 5001),
        "SELECT * FROM (SELECT id FROM users LIMIT 5) AS sub\nLIMIT 5001"
    );
    assert_eq!(
        apply_server_limit("INSERT INTO users (name) VALUES ('a') RETURNING *", 5001),
        "INSERT INTO users (name) VALUES ('a') RETURNING *"
    );
    assert_eq!(
        apply_server_limit(
            "SELECT * FROM users -- check limit 10\nWHERE active = true",
            5001
        ),
        "SELECT * FROM users -- check limit 10\nWHERE active = true\nLIMIT 5001"
    );
    assert_eq!(
        apply_server_limit(
            "SELECT * FROM users /* LIMIT 10 */ WHERE active = true",
            5001
        ),
        "SELECT * FROM users /* LIMIT 10 */ WHERE active = true\nLIMIT 5001"
    );
    assert_eq!(
        apply_server_limit("SELECT rate_limit FROM users", 5001),
        "SELECT rate_limit FROM users\nLIMIT 5001"
    );
    assert_eq!(
        apply_server_limit("SELECT * FROM users -- get all", 5001),
        "SELECT * FROM users -- get all\nLIMIT 5001"
    );
}

struct ReadOnlyTrackingDriver {
    read_only_called: std::sync::atomic::AtomicBool,
    write_called: std::sync::atomic::AtomicBool,
}

#[tokio::test]
async fn restore_stops_before_the_next_statement_and_retains_completed_progress() {
    let driver = ReadOnlyTrackingDriver {
        read_only_called: std::sync::atomic::AtomicBool::new(false),
        write_called: std::sync::atomic::AtomicBool::new(false),
    };
    let cancel = crate::restore_cancellation::RestoreCancellation::default();
    let progress = std::sync::Mutex::new(Vec::new());
    let result = driver
        .execute_script_in(
            None,
            &["first".into(), "second".into()],
            false,
            &|n| {
                progress.lock().unwrap().push(n);
                assert!(cancel.cancel());
            },
            Some(&cancel),
        )
        .await
        .unwrap();
    assert!(result.cancelled);
    assert_eq!(*progress.lock().unwrap(), vec![1]);
}

#[tokio::test]
async fn restore_rejects_cancel_when_the_last_operation_has_started() {
    let driver = ReadOnlyTrackingDriver {
        read_only_called: std::sync::atomic::AtomicBool::new(false),
        write_called: std::sync::atomic::AtomicBool::new(false),
    };
    let cancel = crate::restore_cancellation::RestoreCancellation::default();
    let result = driver
        .execute_script_in(
            None,
            &["only".into()],
            false,
            &|_| assert!(!cancel.cancel()),
            Some(&cancel),
        )
        .await
        .unwrap();
    assert!(!result.cancelled);
}

#[tokio::test]
async fn restore_from_path_streams_statements_reports_bytes_and_honors_cancellation() {
    let dir = std::env::temp_dir().join(format!("ed-stream-restore-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("backup.sql");
    let content = "SELECT 1;\nSELECT 2;\nSELECT 3;\n";
    std::fs::write(&file, content).unwrap();

    let driver = ReadOnlyTrackingDriver {
        read_only_called: std::sync::atomic::AtomicBool::new(false),
        write_called: std::sync::atomic::AtomicBool::new(false),
    };
    let seen = std::sync::Mutex::new(Vec::new());
    let outcome = driver
        .restore_from_path_in(
            None,
            &file,
            false,
            &|count, bytes| seen.lock().unwrap().push((count, bytes)),
            None,
        )
        .await
        .unwrap();
    assert!(!outcome.cancelled);
    assert_eq!(outcome.error_count, 0);
    let recorded = seen.lock().unwrap().clone();
    assert_eq!(recorded.len(), 3);
    assert_eq!(recorded[0].0, 1);
    assert_eq!(recorded[2].0, 3);
    assert!(recorded[0].1 < recorded[1].1 && recorded[1].1 < recorded[2].1);

    let cancel = std::sync::Arc::new(crate::restore_cancellation::RestoreCancellation::default());
    let cancelled_seen = std::sync::Mutex::new(Vec::new());
    let cancel_for_cb = cancel.clone();
    let cancelled = driver
        .restore_from_path_in(
            None,
            &file,
            false,
            &|count, _| {
                cancelled_seen.lock().unwrap().push(count);
                assert!(cancel_for_cb.cancel());
            },
            Some(cancel),
        )
        .await
        .unwrap();
    assert!(cancelled.cancelled);
    assert_eq!(*cancelled_seen.lock().unwrap(), vec![1]);

    std::fs::remove_dir_all(&dir).unwrap();
}

#[async_trait]
impl Driver for ReadOnlyTrackingDriver {
    async fn ping(&self) -> Result<(), AppError> {
        Ok(())
    }
    async fn list_databases(&self) -> Result<Vec<String>, AppError> {
        Ok(vec![])
    }
    async fn list_schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
        Ok(vec![])
    }
    async fn list_tables(&self) -> Result<Vec<TableInfo>, AppError> {
        Ok(vec![])
    }
    async fn describe_table(&self, _table: &str) -> Result<Vec<ColumnInfo>, AppError> {
        Ok(vec![])
    }
    async fn describe_schema(&self) -> Result<Vec<TableSchemaInfo>, AppError> {
        Ok(vec![])
    }
    async fn get_refactor_preview(
        &self,
        _table: &str,
        _column: Option<&str>,
        _new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        Ok(RefactorPreview {
            dependencies: vec![],
            generated_ddl: String::new(),
        })
    }
    async fn list_indexes(&self, _table: &str) -> Result<Vec<IndexInfo>, AppError> {
        Ok(vec![])
    }
    async fn count_rows(&self, _table: &str) -> Result<u64, AppError> {
        Ok(0)
    }
    async fn set_database(&self, _db: &str) -> Result<(), AppError> {
        Ok(())
    }
    async fn run_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
        self.write_called
            .store(true, std::sync::atomic::Ordering::Relaxed);
        Ok(QueryResult::default())
    }
    async fn run_read_only_query(&self, _sql: &str) -> Result<QueryResult, AppError> {
        self.read_only_called
            .store(true, std::sync::atomic::Ordering::Relaxed);
        Ok(QueryResult::default())
    }
}

#[tokio::test]
async fn default_run_read_only_query_in_preserves_read_only_path_when_namespace_is_some() {
    let driver = ReadOnlyTrackingDriver {
        read_only_called: std::sync::atomic::AtomicBool::new(false),
        write_called: std::sync::atomic::AtomicBool::new(false),
    };
    let _ = driver
        .run_read_only_query_in(Some("analytics"), "SELECT 1")
        .await
        .unwrap();
    assert!(driver
        .read_only_called
        .load(std::sync::atomic::Ordering::Relaxed));
    assert!(!driver
        .write_called
        .load(std::sync::atomic::Ordering::Relaxed));
}

#[tokio::test]
async fn noncancellable_console_read_preserves_the_read_only_driver_path() {
    let driver = ReadOnlyTrackingDriver {
        read_only_called: std::sync::atomic::AtomicBool::new(false),
        write_called: std::sync::atomic::AtomicBool::new(false),
    };
    crate::commands::query::run_console_without_cancellation(
        &driver,
        Some("analytics"),
        "SELECT 1",
        true,
    )
    .await
    .unwrap();
    assert!(driver
        .read_only_called
        .load(std::sync::atomic::Ordering::Relaxed));
    assert!(!driver
        .write_called
        .load(std::sync::atomic::Ordering::Relaxed));
}

#[tokio::test]
async fn mcp_query_dispatch_uses_driver_read_only_path() {
    let driver = ReadOnlyTrackingDriver {
        read_only_called: std::sync::atomic::AtomicBool::new(false),
        write_called: std::sync::atomic::AtomicBool::new(false),
    };
    crate::mcp::tools::execute_classified_query(&driver, Some("analytics"), "SELECT 1", true)
        .await
        .unwrap();
    assert!(driver
        .read_only_called
        .load(std::sync::atomic::Ordering::Relaxed));
    assert!(!driver
        .write_called
        .load(std::sync::atomic::Ordering::Relaxed));

    crate::mcp::tools::execute_classified_query(&driver, Some("analytics"), "DELETE FROM t", false)
        .await
        .unwrap();
    assert!(driver
        .write_called
        .load(std::sync::atomic::Ordering::Relaxed));
}
