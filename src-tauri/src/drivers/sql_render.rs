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

    fn literal(&self, value: &Value) -> String {
        scalar(value, |s| postgres_backup::text_literal(Some(s)))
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
}
