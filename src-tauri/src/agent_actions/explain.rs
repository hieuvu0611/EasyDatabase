//! EXPLAIN planning shared by the MCP server and the in-app agent: one place decides what a
//! plan request means, so both adapters apply the same policy.

use crate::drivers::{is_read_only_query, split_sql_statements, Driver};
use crate::error::AppError;

/// A validated plan request.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ExplainPlan {
    pub explain_sql: String,
    /// `ANALYZE` runs the statement for real instead of only planning it.
    pub executes_statement: bool,
    /// The statement itself is a read (backend classification, per engine).
    pub statement_is_read_only: bool,
}

impl ExplainPlan {
    /// MCP policy: running or planning anything that may write needs write permission.
    #[must_use]
    pub(crate) fn requires_write_permission(&self) -> bool {
        self.executes_statement || !self.statement_is_read_only
    }

    /// Agent policy: only plans of read statements are allowed, and they run read-only.
    #[must_use]
    pub(crate) fn allowed_for_agent(&self) -> bool {
        self.statement_is_read_only
    }
}

/// Validates `sql` (exactly one statement) and builds the engine's EXPLAIN statement.
pub(crate) fn plan_explain(
    driver: &dyn Driver,
    engine: &str,
    sql: &str,
    analyze: bool,
) -> Result<ExplainPlan, AppError> {
    if split_sql_statements(sql).len() > 1 {
        return Err(AppError::new(
            "explain_query only supports a single SQL statement.",
        ));
    }
    Ok(ExplainPlan {
        explain_sql: driver.explain_statement(sql, analyze),
        executes_statement: analyze,
        statement_is_read_only: is_read_only_query(engine, sql),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drivers::mysql::MysqlDriver;
    use crate::drivers::postgres::PostgresDriver;
    use std::collections::HashMap;
    use std::sync::RwLock;

    fn pg() -> PostgresDriver {
        PostgresDriver {
            pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db")
                .unwrap_or_else(|e| panic!("lazy pool: {e}")),
            schema: RwLock::new("public".into()),
            type_cache: RwLock::new(HashMap::new()),
        }
    }

    fn my() -> MysqlDriver {
        MysqlDriver {
            pool: sqlx::MySqlPool::connect_lazy("mysql://u@localhost/db")
                .unwrap_or_else(|e| panic!("lazy pool: {e}")),
        }
    }

    #[tokio::test]
    async fn engine_syntax_is_unchanged_from_what_mcp_used_to_build() {
        let plan = |d: &dyn Driver, engine: &str, analyze: bool| {
            plan_explain(d, engine, "SELECT 1", analyze)
                .unwrap_or_else(|e| panic!("plan: {e}"))
                .explain_sql
        };
        let (pg, my) = (pg(), my());
        assert_eq!(
            plan(&pg, "postgres", false),
            "EXPLAIN (COSTS, VERBOSE, FORMAT JSON) SELECT 1"
        );
        assert_eq!(
            plan(&pg, "postgres", true),
            "EXPLAIN (ANALYZE, COSTS, VERBOSE, BUFFERS, FORMAT JSON) SELECT 1"
        );
        assert_eq!(plan(&my, "mysql", false), "EXPLAIN FORMAT=JSON SELECT 1");
        assert_eq!(plan(&my, "mysql", true), "EXPLAIN ANALYZE SELECT 1");
    }

    #[tokio::test]
    async fn mcp_and_agent_policies_derive_from_the_same_plan() {
        let pg = pg();
        let read =
            plan_explain(&pg, "postgres", "SELECT 1", false).unwrap_or_else(|e| panic!("{e}"));
        assert!(!read.requires_write_permission());
        assert!(read.allowed_for_agent());

        // ANALYZE executes: MCP needs write permission, the agent may still plan a read.
        let analyzed =
            plan_explain(&pg, "postgres", "SELECT 1", true).unwrap_or_else(|e| panic!("{e}"));
        assert!(analyzed.requires_write_permission());
        assert!(analyzed.allowed_for_agent());

        // Statements that write (including SELECT INTO) are refused for the agent, gated for MCP.
        for sql in ["DELETE FROM users", "SELECT * INTO copy FROM users"] {
            let plan = plan_explain(&pg, "postgres", sql, false).unwrap_or_else(|e| panic!("{e}"));
            assert!(plan.requires_write_permission(), "{sql}");
            assert!(!plan.allowed_for_agent(), "{sql}");
        }
    }

    #[tokio::test]
    async fn multiple_statements_are_rejected() {
        let pg = pg();
        assert!(plan_explain(&pg, "postgres", "SELECT 1; DROP TABLE t", false).is_err());
    }
}
