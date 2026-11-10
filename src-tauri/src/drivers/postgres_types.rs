use super::postgres_decode::{decode_pg_raw, float_value};
use super::postgres_write_types::{write_param, PgWriteType, WriteTypes};
use super::*;

/// Column decoder chosen once per result set. Plain scalars use sqlx's typed decoders;
/// everything else (numeric, dates/times, arrays, network, geometry, enums, …) goes through
/// the panic-free binary decoder in `postgres_decode`.
#[derive(Clone, Copy, Debug)]
pub(super) enum PgColumnType {
    Bool,
    Int2,
    Int4,
    Int8,
    Float4,
    Float8,
    Json,
    Uuid,
    Text,
    Raw,
}

pub(super) fn classify_pg_type(name: &str) -> PgColumnType {
    match name.to_uppercase().as_str() {
        "BOOL" | "BOOLEAN" => PgColumnType::Bool,
        "INT2" | "SMALLINT" | "SMALLSERIAL" => PgColumnType::Int2,
        "INT4" | "INT" | "INTEGER" | "SERIAL" => PgColumnType::Int4,
        "INT8" | "BIGINT" | "BIGSERIAL" => PgColumnType::Int8,
        "FLOAT4" | "REAL" => PgColumnType::Float4,
        "FLOAT8" | "DOUBLE PRECISION" => PgColumnType::Float8,
        "JSON" | "JSONB" => PgColumnType::Json,
        "UUID" => PgColumnType::Uuid,
        "VARCHAR" | "CHAR" | "BPCHAR" | "TEXT" | "NAME" => PgColumnType::Text,
        _ => PgColumnType::Raw,
    }
}

pub(super) fn decode_pg_cell(
    row: &sqlx::postgres::PgRow,
    i: usize,
    col_type: PgColumnType,
) -> Value {
    let res = match col_type {
        PgColumnType::Bool => row
            .try_get::<Option<bool>, _>(i)
            .map(|v| v.map_or(Value::Null, Value::Bool)),
        PgColumnType::Int2 => row
            .try_get::<Option<i16>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        PgColumnType::Int4 => row
            .try_get::<Option<i32>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        PgColumnType::Int8 => row
            .try_get::<Option<i64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        PgColumnType::Float4 => row
            .try_get::<Option<f32>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| float_value(f64::from(n)))),
        PgColumnType::Float8 => row
            .try_get::<Option<f64>, _>(i)
            .map(|v| v.map_or(Value::Null, float_value)),
        PgColumnType::Json => row
            .try_get::<Option<sqlx::types::Json<serde_json::Value>>, _>(i)
            .map(|v| v.map_or(Value::Null, |j| j.0)),
        PgColumnType::Uuid => row
            .try_get::<Option<sqlx::types::Uuid>, _>(i)
            .map(|v| v.map_or(Value::Null, |u| Value::String(u.to_string()))),
        PgColumnType::Text => row
            .try_get::<Option<String>, _>(i)
            .map(|v| v.map_or(Value::Null, Value::String)),
        PgColumnType::Raw => return decode_pg_raw(row, i),
    };

    res.unwrap_or_else(|_| decode_pg_raw(row, i))
}

/// Reject a lossy update against the current row, in the same SQL statement that writes it.
/// The volatile error expression must not be folded by PostgreSQL's planner.
#[must_use]
pub(super) fn update_param(
    n: usize,
    column: &str,
    info_type: &str,
    cast: Option<&PgWriteType>,
) -> String {
    let value = write_param(n, info_type, cast);
    let Some(ty) = cast.filter(|ty| ty.category == "A") else {
        return value;
    };
    let column = format!("\"{}\"", column.replace('"', "\"\""));
    format!(
        "(CASE WHEN ${n}::text IS NULL OR left(ltrim(${n}::text), 1) = '[' OR NOT EXISTS \
         (SELECT 1 FROM generate_series(1, coalesce(array_ndims({column}), 0)) AS ed_dim(i) \
         WHERE array_lower({column}, ed_dim.i) <> 1) THEN {value} \
         ELSE ('Cannot safely update PostgreSQL array with non-default lower bounds: ' || pg_catalog.clock_timestamp()::text)::{} END)",
        ty.cast
    )
}

/// Builds the `UPDATE ... SET ... WHERE ...` statement for a single row in `apply_batch_edits`,
/// including NULL-safe optimistic lock predicates for every column in `upd.expected`.
/// Columns found in `casts` get `$n::text::<type>` placeholders (see `postgres_write_types`).
#[must_use]
pub(super) fn build_batch_update_sql(
    table_quoted: &str,
    upd: &crate::model::UpdateRowInput,
    col_types: &HashMap<String, String>,
    casts: &WriteTypes,
) -> String {
    let info = |col: &str| col_types.get(col).map_or("", String::as_str);
    let mut param_index = 1;
    let mut set_clauses = Vec::new();
    for col in upd.values.keys() {
        let placeholder = update_param(param_index, col, info(col), casts.get(col));
        set_clauses.push(format!("\"{}\" = {placeholder}", col.replace('"', "\"\"")));
        param_index += 1;
    }

    let pk_pairs = upd.pk_pairs().unwrap_or_default();
    let mut where_clauses = Vec::with_capacity(pk_pairs.len());
    for (pk_col, _) in pk_pairs {
        let placeholder = write_param(param_index, info(pk_col), casts.get(pk_col));
        where_clauses.push(format!(
            "\"{}\" = {placeholder}",
            pk_col.replace('"', "\"\"")
        ));
        param_index += 1;
    }

    let expected_cols: Vec<ExpectedColumn> = upd
        .expected
        .keys()
        .map(|col| {
            (
                col.as_str(),
                col_types.get(col).map(String::as_str),
                casts.get(col),
            )
        })
        .collect();
    format!(
        "UPDATE {} SET {} WHERE {}{}",
        table_quoted,
        set_clauses.join(", "),
        where_clauses.join(" AND "),
        expected_predicates(&expected_cols, param_index)
    )
}

/// `(column name, information_schema type, exact write type)`.
pub(super) type ExpectedColumn<'a> = (&'a str, Option<&'a str>, Option<&'a PgWriteType>);

/// ` AND "col" IS NOT DISTINCT FROM $n` for every expected column (NULL-safe), numbering
/// placeholders from `first_param`. Columns whose PostgreSQL type lacks a direct `=`
/// operator (`json`, `xml`, and geometric types) are cast to a comparable representation.
#[must_use]
pub(super) fn expected_predicates(cols: &[ExpectedColumn], first_param: usize) -> String {
    cols.iter()
        .enumerate()
        .map(|(i, (name, col_type, cast))| {
            let n = first_param + i;
            let quoted = format!("\"{}\"", name.replace('"', "\"\""));
            let ty = col_type.unwrap_or("").trim().to_ascii_lowercase();
            if ty == "json" {
                format!(" AND {quoted}::jsonb IS NOT DISTINCT FROM ${n}::jsonb")
            } else if matches!(
                ty.as_str(),
                "xml" | "point" | "line" | "lseg" | "box" | "path" | "polygon" | "circle"
            ) {
                format!(" AND {quoted}::text IS NOT DISTINCT FROM ${n}::text")
            } else {
                let placeholder = write_param(n, &ty, *cast);
                format!(" AND {quoted} IS NOT DISTINCT FROM {placeholder}")
            }
        })
        .collect()
}

pub(super) fn empty_string_binds_as_null(column_type: &str) -> bool {
    let ty = column_type.to_lowercase();
    [
        "uuid",
        "bool",
        "int",
        "double",
        "float8",
        "real",
        "float4",
        "numeric",
        "decimal",
        "date",
        "timestamp",
    ]
    .iter()
    .any(|part| ty.contains(part))
}

pub(super) fn bind_postgres_value_typed<'q>(
    query: sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments>,
    val: &'q serde_json::Value,
    col_type: Option<&str>,
) -> sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments> {
    let type_str = col_type.unwrap_or("").to_lowercase();

    // 1. Handle NULL
    if val.is_null() {
        if type_str.contains("uuid") {
            return query.bind(None::<uuid::Uuid>);
        } else if type_str.contains("bool") {
            return query.bind(None::<bool>);
        } else if type_str.contains("smallint") {
            return query.bind(None::<i16>);
        } else if type_str.contains("bigint") {
            return query.bind(None::<i64>);
        } else if type_str.contains("int") {
            return query.bind(None::<i32>);
        } else if type_str.contains("double") || type_str.contains("float8") {
            return query.bind(None::<f64>);
        } else if type_str.contains("real") || type_str.contains("float4") {
            return query.bind(None::<f32>);
        } else if type_str.contains("numeric") || type_str.contains("decimal") {
            return query.bind(None::<bigdecimal::BigDecimal>);
        } else if type_str.contains("date") && !type_str.contains("time") {
            return query.bind(None::<chrono::NaiveDate>);
        } else if type_str.contains("timestamp with time zone") || type_str.contains("timestamptz")
        {
            return query.bind(None::<chrono::DateTime<chrono::Utc>>);
        } else if type_str.contains("timestamp") {
            return query.bind(None::<chrono::NaiveDateTime>);
        } else if type_str.contains("json") {
            return query.bind(None::<sqlx::types::Json<serde_json::Value>>);
        } else {
            return query.bind(None::<String>);
        }
    }

    // 2. Specific column types
    if type_str.contains("uuid") {
        match val {
            serde_json::Value::String(s) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    query.bind(None::<uuid::Uuid>)
                } else if let Ok(u) = uuid::Uuid::parse_str(trimmed) {
                    query.bind(u)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("bool") {
        match val {
            serde_json::Value::Bool(b) => query.bind(*b),
            serde_json::Value::String(s) => {
                let lower = s.trim().to_lowercase();
                if lower == "true" || lower == "t" || lower == "1" || lower == "yes" {
                    query.bind(true)
                } else if lower == "false" || lower == "f" || lower == "0" || lower == "no" {
                    query.bind(false)
                } else if lower.is_empty() {
                    query.bind(None::<bool>)
                } else {
                    query.bind(s)
                }
            }
            serde_json::Value::Number(n) => query.bind(n.as_i64().is_some_and(|i| i != 0)),
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("smallint") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_i64().map(|v| v as i16)),
            serde_json::Value::String(s) => {
                if let Ok(i) = s.trim().parse::<i16>() {
                    query.bind(i)
                } else if s.trim().is_empty() {
                    query.bind(None::<i16>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("bigint") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_i64()),
            serde_json::Value::String(s) => {
                if let Ok(i) = s.trim().parse::<i64>() {
                    query.bind(i)
                } else if s.trim().is_empty() {
                    query.bind(None::<i64>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("int") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_i64().map(|v| v as i32)),
            serde_json::Value::String(s) => {
                if let Ok(i) = s.trim().parse::<i32>() {
                    query.bind(i)
                } else if s.trim().is_empty() {
                    query.bind(None::<i32>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("double") || type_str.contains("float8") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_f64()),
            serde_json::Value::String(s) => {
                if let Ok(f) = s.trim().parse::<f64>() {
                    query.bind(f)
                } else if s.trim().is_empty() {
                    query.bind(None::<f64>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("real") || type_str.contains("float4") {
        match val {
            serde_json::Value::Number(n) => query.bind(n.as_f64().map(|v| v as f32)),
            serde_json::Value::String(s) => {
                if let Ok(f) = s.trim().parse::<f32>() {
                    query.bind(f)
                } else if s.trim().is_empty() {
                    query.bind(None::<f32>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("numeric") || type_str.contains("decimal") {
        match val {
            serde_json::Value::Number(n) => {
                if let Ok(dec) = bigdecimal::BigDecimal::from_str(&n.to_string()) {
                    query.bind(dec)
                } else {
                    query.bind(n.as_f64())
                }
            }
            serde_json::Value::String(s) => {
                if let Ok(dec) = bigdecimal::BigDecimal::from_str(s.trim()) {
                    query.bind(dec)
                } else if s.trim().is_empty() {
                    query.bind(None::<bigdecimal::BigDecimal>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("date") && !type_str.contains("time") {
        match val {
            serde_json::Value::String(s) => {
                let trimmed = s.trim();
                if let Ok(d) = chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                    query.bind(d)
                } else if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                    query.bind(dt.date_naive())
                } else if trimmed.is_empty() {
                    query.bind(None::<chrono::NaiveDate>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("timestamp with time zone") || type_str.contains("timestamptz") {
        match val {
            serde_json::Value::String(s) => {
                let trimmed = s.trim();
                if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                    query.bind(dt.with_timezone(&chrono::Utc))
                } else if let Ok(dt) =
                    chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S")
                {
                    query.bind(chrono::DateTime::<chrono::Utc>::from_naive_utc_and_offset(
                        dt,
                        chrono::Utc,
                    ))
                } else if trimmed.is_empty() {
                    query.bind(None::<chrono::DateTime<chrono::Utc>>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("timestamp") {
        match val {
            serde_json::Value::String(s) => {
                let trimmed = s.trim();
                if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S")
                {
                    query.bind(dt)
                } else if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                    query.bind(dt.naive_utc())
                } else if trimmed.is_empty() {
                    query.bind(None::<chrono::NaiveDateTime>)
                } else {
                    query.bind(s)
                }
            }
            _ => query.bind(val.to_string()),
        }
    } else if type_str.contains("json") {
        match val {
            serde_json::Value::String(s) => {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(s) {
                    query.bind(sqlx::types::Json(parsed))
                } else {
                    query.bind(sqlx::types::Json(val.clone()))
                }
            }
            serde_json::Value::Array(_) | serde_json::Value::Object(_) => {
                query.bind(sqlx::types::Json(val.clone()))
            }
            _ => query.bind(sqlx::types::Json(val.clone())),
        }
    } else if type_str.contains("char")
        || type_str.contains("text")
        || type_str.contains("citext")
        || type_str.contains("name")
    {
        // String columns: ALWAYS bind as String! NEVER parse as UUID or Date!
        match val {
            serde_json::Value::String(s) => query.bind(s),
            serde_json::Value::Bool(b) => query.bind(b.to_string()),
            serde_json::Value::Number(n) => query.bind(n.to_string()),
            serde_json::Value::Array(a) => query.bind(serde_json::to_string(a).unwrap_or_default()),
            serde_json::Value::Object(o) => {
                query.bind(serde_json::to_string(o).unwrap_or_default())
            }
            serde_json::Value::Null => query.bind(None::<String>),
        }
    } else {
        // Fallback (when column type is unknown or not provided):
        // Treat strings as String without guessing UUID or Date!
        match val {
            serde_json::Value::Null => query.bind(None::<String>),
            serde_json::Value::Bool(b) => query.bind(*b),
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    query.bind(i)
                } else if let Some(f) = n.as_f64() {
                    query.bind(f)
                } else {
                    query.bind(n.to_string())
                }
            }
            serde_json::Value::String(s) => query.bind(s),
            serde_json::Value::Array(a) => query.bind(serde_json::to_string(a).unwrap_or_default()),
            serde_json::Value::Object(o) => {
                query.bind(serde_json::to_string(o).unwrap_or_default())
            }
        }
    }
}
