//! SQL literal rendering for table export (`ExportFormat::Sql`), one impl per dialect.
//! Identifier quoting reuses each engine's single shared helper.

use serde_json::Value;

use super::export_stream::SqlRenderer;
use super::{mysql, postgres_backup};

pub struct PgRenderer;
pub struct MysqlRenderer;

fn scalar(value: &Value, text: impl Fn(&str) -> String) -> String {
    match value {
        Value::Null => "NULL".to_string(),
        Value::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => text(s),
        other => text(&other.to_string()),
    }
}

impl SqlRenderer for PgRenderer {
    fn quote_ident(&self, name: &str) -> String {
        postgres_backup::quote_ident(name)
    }

    fn qualified_table(&self, namespace: Option<&str>, table: &str) -> String {
        let trimmed = table.trim();
        if let Some(ns) = namespace.map(str::trim).filter(|s| !s.is_empty()) {
            let quoted_prefix = format!("{}.", self.quote_ident(ns));
            let rest = trimmed.strip_prefix(&quoted_prefix).unwrap_or(trimmed);
            let clean = rest
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .unwrap_or(rest)
                .replace("\"\"", "\"");
            return format!("{}.{}", self.quote_ident(ns), self.quote_ident(&clean));
        }
        if let Some(inner) = trimmed
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .filter(|s| !s.contains("\".\""))
        {
            return self.quote_ident(&inner.replace("\"\"", "\""));
        }
        trimmed
            .split('.')
            .map(|part| self.quote_ident(part))
            .collect::<Vec<_>>()
            .join(".")
    }

    fn literal(&self, value: &Value) -> String {
        scalar(value, |s| postgres_backup::text_literal(Some(s)))
    }

    fn transfer_literal(&self, value: &Value) -> String {
        super::sql_money::render(value).unwrap_or_else(|| self.literal(value))
    }
}

impl SqlRenderer for MysqlRenderer {
    fn quote_ident(&self, name: &str) -> String {
        mysql::quote_ident(name)
    }

    fn literal(&self, value: &Value) -> String {
        scalar(value, |s| {
            format!("'{}'", s.replace('\\', "\\\\").replace('\'', "''"))
        })
    }

    fn drop_foreign_key_sql(&self, table: &str, fk: &str) -> String {
        format!(
            "ALTER TABLE {} DROP FOREIGN KEY {};\n\n",
            self.quote_ident(table),
            self.quote_ident(fk)
        )
    }

    fn drop_index_sql(&self, table: &str, index: &str) -> String {
        format!(
            "DROP INDEX {} ON {};\n\n",
            self.quote_ident(index),
            self.quote_ident(table)
        )
    }

    fn alter_column_clauses(
        &self,
        col_name: &str,
        dtype: &str,
        new_nullable: bool,
        type_changed: bool,
        null_changed: bool,
    ) -> Vec<String> {
        if type_changed || null_changed {
            let null_str = if new_nullable { "NULL" } else { "NOT NULL" };
            vec![format!(
                "MODIFY COLUMN {} {} {}",
                self.quote_ident(col_name),
                dtype,
                null_str
            )]
        } else {
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pg_renders_scalars_and_escapes() {
        let r = PgRenderer;
        assert_eq!(r.literal(&Value::Null), "NULL");
        assert_eq!(r.literal(&json!(true)), "TRUE");
        assert_eq!(r.literal(&json!(42)), "42");
        assert_eq!(r.literal(&json!(1.5)), "1.5");
        assert_eq!(r.literal(&json!("O'Brien")), "'O''Brien'");
        assert_eq!(r.literal(&json!("C:\\x")), "E'C:\\\\x'");
        assert_eq!(r.literal(&json!({"a": 1})), "'{\"a\":1}'");
        assert_eq!(r.quote_ident("we\"ird"), "\"we\"\"ird\"");
    }

    #[test]
    fn mysql_escapes_backslash_and_quotes() {
        let r = MysqlRenderer;
        assert_eq!(r.literal(&json!("a'b\\c")), "'a''b\\\\c'");
        assert_eq!(r.literal(&json!(false)), "FALSE");
        assert_eq!(r.literal(&json!([1, "x"])), "'[1,\"x\"]'");
        assert_eq!(r.quote_ident("a`b"), "`a``b`");
    }

    #[test]
    fn pg_qualifies_tables_with_schema_or_dotted_name() {
        let r = PgRenderer;
        assert_eq!(
            r.qualified_table(Some("sales"), "orders"),
            "\"sales\".\"orders\""
        );
        assert_eq!(
            r.qualified_table(Some("sales"), "events.v2"),
            "\"sales\".\"events.v2\""
        );
        assert_eq!(
            r.qualified_table(Some("sales"), "\"sales\".\"events.v2\""),
            "\"sales\".\"events.v2\""
        );
        assert_eq!(
            r.qualified_table(Some(" "), "public.orders"),
            "\"public\".\"orders\""
        );
        assert_eq!(r.qualified_table(None, "\"events.v2\""), "\"events.v2\"");
        assert_eq!(r.qualified_table(None, "we\"ird"), "\"we\"\"ird\"");
    }

    #[test]
    fn mysql_ignores_namespace_and_keeps_dots_in_one_identifier() {
        let r = MysqlRenderer;
        assert_eq!(r.qualified_table(Some("shop"), "a.b"), "`a.b`");
    }
}
