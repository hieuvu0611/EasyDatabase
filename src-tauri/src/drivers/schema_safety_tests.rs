#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::{schema_script_statements, Driver};

#[test]
fn rejects_transaction_control_in_schema_scripts() {
    assert!(schema_script_statements("CREATE TABLE x (id int); -- comment\nCOMMIT;").is_err());
    assert!(schema_script_statements("/* comment */ PREPARE TRANSACTION 'x'").is_err());
    assert_eq!(
        schema_script_statements("CREATE TABLE \"a;b\" (id int);")
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn postgres_schema_safety_live() {
    let Ok(url) = std::env::var("TOOLSQL_REVIEW09_PG_URL") else {
        return;
    };
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let driver = super::postgres::PostgresDriver {
        pool: pool.clone(),
        schema: std::sync::RwLock::new("public".into()),
        type_cache: std::sync::RwLock::new(std::collections::HashMap::new()),
    };
    sqlx::raw_sql("CREATE SCHEMA \"review.09\"; CREATE TABLE \"review.09\".\"a\"\"b\" (\"old\"\"name\" int); CREATE VIEW \"review.09\".v1 AS SELECT * FROM \"review.09\".\"a\"\"b\"; CREATE VIEW \"review.09\".v2 AS SELECT * FROM \"review.09\".v1;").execute(&pool).await.unwrap();
    let preview = driver
        .get_refactor_preview_in(Some("review.09"), "a\"b", Some("old\"name"), "new\"name")
        .await
        .unwrap();
    assert!(!preview.generated_ddl.contains("DROP"));
    driver
        .execute_schema_script_in(Some("review.09"), &preview.generated_ddl)
        .await
        .unwrap();
    sqlx::query("SELECT * FROM \"review.09\".v2")
        .execute(&pool)
        .await
        .unwrap();
    let failure = driver
        .execute_schema_script_in(
            Some("review.09"),
            "CREATE TABLE rolled_back (id int); ALTER TABLE missing_table ADD COLUMN x int;",
        )
        .await
        .unwrap_err();
    assert!(failure.0.contains("rolled back"));
    let exists: (Option<String>,) =
        sqlx::query_as("SELECT to_regclass('\"review.09\".rolled_back')::text")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(exists.0.is_none());
    sqlx::query("CREATE TABLE public.review09_not_in_target (id int)")
        .execute(&pool)
        .await
        .unwrap();
    assert!(driver
        .execute_schema_script_in(Some("review.09"), "DROP TABLE review09_not_in_target;")
        .await
        .is_err());
    let exists: (Option<String>,) =
        sqlx::query_as("SELECT to_regclass('public.review09_not_in_target')::text")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(exists.0.is_some());
    sqlx::query("DROP TABLE public.review09_not_in_target")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::raw_sql("CREATE TABLE \"review.09\".shadow (id int); CREATE TEMP TABLE shadow (id int);")
        .execute(&pool)
        .await
        .unwrap();
    driver
        .execute_schema_script_in(Some("review.09"), "DROP TABLE shadow;")
        .await
        .unwrap();
    let exists: (Option<String>,) =
        sqlx::query_as("SELECT to_regclass('\"review.09\".shadow')::text")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(exists.0.is_none());
    sqlx::query("SELECT * FROM pg_temp.shadow")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DROP SCHEMA \"review.09\" CASCADE")
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn mariadb_schema_script_live() {
    let Ok(url) = std::env::var("TOOLSQL_REVIEW09_MARIADB_URL") else {
        return;
    };
    let pool = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let driver = super::mysql::MysqlDriver { pool: pool.clone() };
    driver
        .execute_schema_script_in(None, "CREATE TABLE review09_mariadb (id int); ALTER TABLE review09_mariadb ADD COLUMN name text;")
        .await
        .unwrap();
    let columns: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'review09_mariadb'")
        .fetch_one(&pool).await.unwrap();
    assert_eq!(columns.0, 2);
    sqlx::query("DROP TABLE review09_mariadb")
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn mysql_schema_safety_live() {
    let Ok(url) = std::env::var("TOOLSQL_REVIEW09_MYSQL_URL") else {
        return;
    };
    let pool = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let driver = super::mysql::MysqlDriver { pool: pool.clone() };
    driver
        .execute_schema_script_in(Some("review09"), "CREATE TABLE `a``b` (`old``name` int);")
        .await
        .unwrap();
    let default_preview = driver
        .get_refactor_preview_in(None, "a`b", Some("old`name"), "new`name")
        .await
        .unwrap();
    assert!(default_preview.generated_ddl.contains("`review09`.`a``b`"));
    let preview = driver
        .get_refactor_preview_in(Some("review09"), "a`b", Some("old`name"), "new`name")
        .await
        .unwrap();
    driver
        .execute_schema_script_in(Some("review09"), &preview.generated_ddl)
        .await
        .unwrap();
    sqlx::query("CREATE VIEW v1 AS SELECT * FROM `a``b`")
        .execute(&pool)
        .await
        .unwrap();
    assert!(driver
        .get_refactor_preview_in(Some("review09"), "a`b", None, "other")
        .await
        .is_err());
    let failure = driver
        .execute_schema_script_in(
            Some("review09"),
            "CREATE TABLE partial_result (id int); ALTER TABLE missing_table ADD COLUMN x int;",
        )
        .await
        .unwrap_err();
    assert!(failure.0.contains("earlier changes may have been applied"));
    let exists: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'review09' AND table_name = 'partial_result'").fetch_one(&pool).await.unwrap();
    assert_eq!(exists.0, 1);
    sqlx::query("CREATE TABLE shadow (id int)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("CREATE TEMPORARY TABLE shadow (id int)")
        .execute(&pool)
        .await
        .unwrap();
    driver
        .execute_schema_script_in(Some("review09"), "DROP TABLE shadow;")
        .await
        .unwrap();
    let exists: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'review09' AND table_name = 'shadow'")
        .fetch_one(&pool).await.unwrap();
    assert_eq!(exists.0, 0);
    sqlx::query("SELECT * FROM shadow")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DROP VIEW v1").execute(&pool).await.unwrap();
    sqlx::query("DROP TABLE `a``b`, partial_result")
        .execute(&pool)
        .await
        .unwrap();
}
