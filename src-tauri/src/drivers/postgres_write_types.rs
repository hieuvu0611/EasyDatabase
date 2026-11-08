//! Write-side typing for PostgreSQL row edits.
//!
//! Every bound value is sent as `$n::text::<schema>.<typname>` so PostgreSQL's own input
//! function parses it. That accepts exactly what the grid displays for every type
//! (interval, inet, money, timetz, enums, ranges, `infinity`, …) instead of failing with
//! "column is of type X but expression is of type text". The internal type name is used,
//! not `format_type`, because `::character` / `::bit` would silently mean length 1.
//! Arrays, composites and hstore are displayed as JSON, so they are converted back to
//! PostgreSQL literal syntax before binding.

use super::*;

/// Exact type of one column, as needed to cast a text parameter into it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct PgWriteType {
    /// Schema-qualified, quoted internal type name, e.g. `pg_catalog._int4`, `public.mood`.
    pub cast: String,
    /// `pg_type.typcategory` of the (domain base) type: `A` array, `C` composite, …
    pub category: String,
    /// Internal name of the (domain base) type, e.g. `hstore`.
    pub base_name: String,
}

pub(super) type WriteTypes = HashMap<String, PgWriteType>;

const WRITE_TYPES_SQL: &str = "\
    SELECT a.attname::text, \
           quote_ident(tn.nspname) || '.' || quote_ident(t.typname), \
           COALESCE(bt.typcategory, t.typcategory)::text, \
           COALESCE(bt.typname, t.typname)::text \
    FROM pg_catalog.pg_attribute a \
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
    JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace \
    JOIN pg_catalog.pg_type t ON t.oid = a.atttypid \
    JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace \
    LEFT JOIN pg_catalog.pg_type bt ON t.typtype = 'd' AND bt.oid = t.typbasetype \
    WHERE cn.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped";

impl PostgresDriver {
    /// Column → exact write type for `schema.table`.
    pub(super) async fn load_write_types(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<WriteTypes, AppError> {
        let rows: Vec<(String, String, String, String)> = sqlx::query_as(WRITE_TYPES_SQL)
            .bind(schema)
            .bind(table)
            .fetch_all(&self.pool)
            .await
            .map_err(|e| {
                AppError::new(format!(
                    "failed to read column types of \"{schema}\".\"{table}\": {e}"
                ))
            })?;
        Ok(rows
            .into_iter()
            .map(|(name, cast, category, base_name)| {
                (
                    name,
                    PgWriteType {
                        cast,
                        category,
                        base_name,
                    },
                )
            })
            .collect())
    }
}

/// Placeholder for parameter `n` of a column. Falls back to the legacy form when the
/// column's exact type is unknown.
#[must_use]
pub(super) fn write_param(n: usize, info_type: &str, cast: Option<&PgWriteType>) -> String {
    match cast {
        Some(t) if matches!(t.base_name.as_str(), "money" | "_money") => {
            let (numeric, money) = if t.base_name == "money" {
                ("numeric", "money")
            } else {
                ("numeric[]", "money[]")
            };
            let input = format!("${n}::text::{numeric}");
            let converted = format!("({input})::{money}");
            format!("(CASE WHEN ({converted})::{numeric} IS NOT DISTINCT FROM {input} THEN {converted} ELSE ('Money value cannot be represented in target lc_monetary ' || current_setting('lc_monetary'))::{money} END)::{}", t.cast)
        }
        Some(t) => format!("${n}::text::{}", t.cast),
        None if info_type.to_lowercase().contains("uuid") => format!("${n}::uuid"),
        None => format!("${n}"),
    }
}

/// Binds `val` for a column, converting displayed JSON back to PostgreSQL literal syntax
/// for arrays, composites and hstore.
pub(super) fn bind_write_value<'q>(
    query: sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments>,
    val: &'q Value,
    info_type: Option<&str>,
    cast: Option<&PgWriteType>,
) -> sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments> {
    let Some(ty) = cast else {
        return bind_postgres_value_typed(query, val, info_type);
    };
    if let Some(literal) = structured_literal(val, ty) {
        return query.bind(literal);
    }
    if TYPED_BIND_BASES.contains(&ty.base_name.as_str()) {
        return bind_postgres_value_typed(query, val, info_type);
    }
    // Everything else (enum, interval, inet, money, bytea, ranges, …) is parsed by the
    // type's own input function from its text form — exactly what the grid displays.
    match val {
        Value::Null => query.bind(None::<String>),
        Value::String(s) => query.bind(s.as_str()),
        other => query.bind(other.to_string()),
    }
}

/// Base types whose values keep the typed binding of `bind_postgres_value_typed`
/// (format-tolerant date/number parsing, empty string → NULL, …).
const TYPED_BIND_BASES: [&str; 17] = [
    "bool",
    "int2",
    "int4",
    "int8",
    "float4",
    "float8",
    "numeric",
    "date",
    "timestamp",
    "timestamptz",
    "json",
    "jsonb",
    "uuid",
    "text",
    "varchar",
    "bpchar",
    "name",
];

/// `Some(literal)` when `val` is (or is a JSON string of) the JSON form the grid shows for
/// an array / composite / hstore column. Text already in PostgreSQL syntax passes through.
#[must_use]
pub(super) fn structured_literal(val: &Value, ty: &PgWriteType) -> Option<String> {
    let parsed;
    let json = match val {
        Value::String(s) if s.trim_start().starts_with(['[', '{']) => {
            parsed = serde_json::from_str::<Value>(s).ok()?;
            &parsed
        }
        other => other,
    };
    match (ty.category.as_str(), json) {
        ("A", Value::Array(_)) => Some(array_literal(json)),
        ("C", Value::Array(fields)) => Some(row_literal(fields)),
        _ if ty.base_name == "hstore" => match json {
            Value::Object(map) => Some(hstore_literal(map)),
            _ => None,
        },
        _ => None,
    }
}

fn quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

fn scalar_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// `["a", null, ["b"]]` → `{"a",NULL,{"b"}}`.
fn array_literal(v: &Value) -> String {
    match v {
        Value::Array(items) => {
            let inner: Vec<String> = items.iter().map(array_literal).collect();
            format!("{{{}}}", inner.join(","))
        }
        Value::Null => "NULL".into(),
        other => quote(&scalar_text(other)),
    }
}

/// `[1, null, "x"]` → `("1",,"x")`.
fn row_literal(fields: &[Value]) -> String {
    let parts: Vec<String> = fields
        .iter()
        .map(|f| match f {
            Value::Null => String::new(),
            Value::Array(_) => quote(&array_literal(f)),
            other => quote(&scalar_text(other)),
        })
        .collect();
    format!("({})", parts.join(","))
}

/// `{"a": "1", "b": null}` → `"a"=>"1", "b"=>NULL`.
fn hstore_literal(map: &serde_json::Map<String, Value>) -> String {
    map.iter()
        .map(|(k, v)| match v {
            Value::Null => format!("{}=>NULL", quote(k)),
            other => format!("{}=>{}", quote(k), quote(&scalar_text(other))),
        })
        .collect::<Vec<_>>()
        .join(", ")
}
