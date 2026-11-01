use super::*;

pub(crate) async fn describe_table_on_connection_in(
    conn: &mut sqlx::MySqlConnection,
    namespace: Option<&str>,
    table: &str,
) -> Result<Vec<ColumnInfo>, AppError> {
    let rows = sqlx::query(
        "SELECT column_name, column_type, is_nullable, column_key \
             FROM information_schema.columns \
             WHERE table_schema = COALESCE(?, DATABASE()) AND table_name = ? \
             ORDER BY ordinal_position",
    )
    .bind(namespace)
    .bind(table)
    .fetch_all(&mut *conn)
    .await?;
    rows.into_iter()
        .map(|row| {
            let name = row_string(&row, 0)?;
            let data_type = row_string(&row, 1)?;
            let nullable = row_string(&row, 2)?;
            let key = row_string(&row, 3)?;
            Ok(ColumnInfo {
                name,
                data_type,
                nullable: nullable.eq_ignore_ascii_case("YES"),
                is_pk: key.eq_ignore_ascii_case("PRI"),
            })
        })
        .collect()
}

pub(crate) async fn first_mysql_warning(
    conn: &mut sqlx::MySqlConnection,
) -> Result<Option<String>, AppError> {
    let warnings = conn.fetch_all("SHOW WARNINGS LIMIT 1").await?;
    warnings
        .first()
        .map(|row| row_string(row, 2).map_err(AppError::from))
        .transpose()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MySqlColumnType {
    Bool,
    TinyInt,
    SmallInt,
    Int,
    BigInt,
    BigIntUnsigned,
    Float,
    Double,
    Decimal,
    Date,
    Time,
    DateTime,
    Json,
    Text,
    Bytes,
    Unknown,
}

pub(crate) fn classify_mysql_type(name: &str) -> MySqlColumnType {
    match name.to_uppercase().as_str() {
        "BOOLEAN" | "BOOL" => MySqlColumnType::Bool,
        "TINYINT" => MySqlColumnType::TinyInt,
        "SMALLINT" | "YEAR" => MySqlColumnType::SmallInt,
        "INT" | "INTEGER" | "MEDIUMINT" => MySqlColumnType::Int,
        "BIGINT" => MySqlColumnType::BigInt,
        "BIGINT UNSIGNED" => MySqlColumnType::BigIntUnsigned,
        "FLOAT" => MySqlColumnType::Float,
        "DOUBLE" => MySqlColumnType::Double,
        "DECIMAL" | "NUMERIC" => MySqlColumnType::Decimal,
        "DATE" => MySqlColumnType::Date,
        "TIME" => MySqlColumnType::Time,
        "DATETIME" | "TIMESTAMP" => MySqlColumnType::DateTime,
        "JSON" => MySqlColumnType::Json,
        "VARCHAR" | "CHAR" | "TEXT" | "MEDIUMTEXT" | "LONGTEXT" | "TINYTEXT" | "ENUM" | "SET" => {
            MySqlColumnType::Text
        }
        "BINARY" | "VARBINARY" | "TINYBLOB" | "BLOB" | "MEDIUMBLOB" | "LONGBLOB" => {
            MySqlColumnType::Bytes
        }
        _ => MySqlColumnType::Unknown,
    }
}

/// Converts a MySQL binary cell (`VARBINARY`/`BLOB`/`BINARY`) to a JSON `String`.
/// Valid UTF-8 bytes become a plain string (covering MySQL 8.0+ `information_schema`,
/// `SHOW` outputs, `GROUP_CONCAT`, and `*_bin` collated strings); arbitrary binary
/// data is formatted as a `0x...` hex literal so it never silently degrades to `Null`.
#[must_use]
pub(crate) fn bytes_to_json_value(bytes: Vec<u8>) -> Value {
    match String::from_utf8(bytes) {
        Ok(s) => Value::String(s),
        Err(err) => {
            let raw = err.into_bytes();
            let mut hex = String::with_capacity(2 + raw.len() * 2);
            hex.push_str("0x");
            for b in raw {
                use std::fmt::Write as _;
                let _ = write!(hex, "{b:02x}");
            }
            Value::String(hex)
        }
    }
}

/// Decodes a non-null string column at `idx`, falling back to `Vec<u8>` (UTF-8 lossy)
/// when MySQL 8.0+ returns metadata/system columns with binary collation (`VARBINARY`/`BLOB`).
/// Secondary-index listing for `describe_schema`. `expr_sql` renders a functional key part;
/// prefix lengths are rendered as `col(N)` so they are never mistaken for plain columns.
pub(crate) fn mysql_index_query(expr_sql: &str) -> String {
    format!(
        "SELECT s.TABLE_NAME, s.INDEX_NAME, \
         GROUP_CONCAT(CONCAT(COALESCE(s.COLUMN_NAME, {expr_sql}), \
           IF(s.SUB_PART IS NULL, '', CONCAT('(', s.SUB_PART, ')'))) \
           ORDER BY s.SEQ_IN_INDEX SEPARATOR ', '), \
         MIN(s.NON_UNIQUE), MIN(s.INDEX_TYPE) \
         FROM information_schema.STATISTICS s \
         JOIN information_schema.TABLES t \
           ON s.TABLE_SCHEMA = t.TABLE_SCHEMA AND s.TABLE_NAME = t.TABLE_NAME \
         WHERE s.TABLE_SCHEMA = COALESCE(?, DATABASE()) \
           AND t.TABLE_TYPE = 'BASE TABLE' \
           AND s.INDEX_NAME <> 'PRIMARY' \
         GROUP BY s.TABLE_NAME, s.INDEX_NAME \
         ORDER BY s.TABLE_NAME, s.INDEX_NAME"
    )
}

pub(crate) fn row_string(row: &sqlx::mysql::MySqlRow, idx: usize) -> Result<String, sqlx::Error> {
    row.try_get::<String, _>(idx).or_else(|_| {
        row.try_get::<Vec<u8>, _>(idx)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
    })
}

/// Decodes an optional string column at `idx`, falling back to `Option<Vec<u8>>` (UTF-8 lossy)
/// when MySQL 8.0+ returns metadata/system columns with binary collation (`VARBINARY`/`BLOB`).
pub(crate) fn row_opt_string(
    row: &sqlx::mysql::MySqlRow,
    idx: usize,
) -> Result<Option<String>, sqlx::Error> {
    row.try_get::<Option<String>, _>(idx).or_else(|_| {
        row.try_get::<Option<Vec<u8>>, _>(idx)
            .map(|opt| opt.map(|b| String::from_utf8_lossy(&b).into_owned()))
    })
}

/// Decodes an integer column at `idx` across signed/unsigned/decimal representations.
pub(crate) fn row_i64(row: &sqlx::mysql::MySqlRow, idx: usize) -> Result<i64, sqlx::Error> {
    row.try_get::<i64, _>(idx)
        .or_else(|_| row.try_get::<u64, _>(idx).map(|n| n as i64))
        .or_else(|_| row.try_get::<i32, _>(idx).map(i64::from))
        .or_else(|_| row.try_get::<u32, _>(idx).map(i64::from))
        .or_else(|_| row_string(row, idx).map(|s| s.trim().parse::<i64>().unwrap_or(0)))
}

/// Decodes an optional unsigned integer column at `idx` (e.g. `information_schema.TABLES.TABLE_ROWS`).
pub(crate) fn row_opt_u64(
    row: &sqlx::mysql::MySqlRow,
    idx: usize,
) -> Result<Option<u64>, sqlx::Error> {
    row.try_get::<Option<u64>, _>(idx).or_else(|_| {
        row.try_get::<Option<i64>, _>(idx)
            .map(|opt| opt.map(|n| n.max(0) as u64))
    })
}

pub(crate) fn decode_mysql_cell_fallback(row: &sqlx::mysql::MySqlRow, i: usize) -> Value {
    row.try_get::<Option<String>, _>(i)
        .map(|v| v.map_or(Value::Null, Value::String))
        .or_else(|_| {
            row.try_get::<Option<i64>, _>(i)
                .map(|v| v.map_or(Value::Null, |n| json!(n)))
        })
        .or_else(|_| {
            row.try_get::<Option<u64>, _>(i)
                .map(|v| v.map_or(Value::Null, |n| json!(n)))
        })
        .or_else(|_| {
            row.try_get::<Option<f64>, _>(i)
                .map(|v| v.map_or(Value::Null, |n| json!(n)))
        })
        .or_else(|_| {
            row.try_get::<Option<bool>, _>(i)
                .map(|v| v.map_or(Value::Null, Value::Bool))
        })
        .or_else(|_| {
            row.try_get::<Option<chrono::NaiveDateTime>, _>(i)
                .map(|v| v.map_or(Value::Null, |dt| Value::String(dt.to_string())))
        })
        .or_else(|_| {
            row.try_get::<Option<chrono::NaiveDate>, _>(i)
                .map(|v| v.map_or(Value::Null, |d| Value::String(d.to_string())))
        })
        .or_else(|_| {
            row.try_get::<Option<chrono::NaiveTime>, _>(i)
                .map(|v| v.map_or(Value::Null, |t| Value::String(t.to_string())))
        })
        .or_else(|_| {
            row.try_get::<Option<bigdecimal::BigDecimal>, _>(i)
                .map(|v| v.map_or(Value::Null, |n| Value::String(n.to_string())))
        })
        .or_else(|_| {
            row.try_get::<Option<sqlx::types::Json<serde_json::Value>>, _>(i)
                .map(|v| v.map_or(Value::Null, |j| j.0))
        })
        .or_else(|_| {
            row.try_get::<Option<Vec<u8>>, _>(i)
                .map(|v| v.map_or(Value::Null, bytes_to_json_value))
        })
        .unwrap_or(Value::Null)
}

pub(crate) fn decode_mysql_cell(
    row: &sqlx::mysql::MySqlRow,
    i: usize,
    col_type: MySqlColumnType,
) -> Value {
    let res = match col_type {
        MySqlColumnType::Bool => row
            .try_get::<Option<bool>, _>(i)
            .map(|v| v.map_or(Value::Null, Value::Bool)),
        MySqlColumnType::TinyInt => row
            .try_get::<Option<i8>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n)))
            .or_else(|_| {
                row.try_get::<Option<bool>, _>(i)
                    .map(|v| v.map_or(Value::Null, Value::Bool))
            }),
        MySqlColumnType::SmallInt => row
            .try_get::<Option<i16>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        MySqlColumnType::Int => row
            .try_get::<Option<i32>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n)))
            .or_else(|_| {
                row.try_get::<Option<u32>, _>(i)
                    .map(|v| v.map_or(Value::Null, |n| json!(n)))
            }),
        MySqlColumnType::BigInt => row
            .try_get::<Option<i64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n)))
            .or_else(|_| {
                row.try_get::<Option<u64>, _>(i)
                    .map(|v| v.map_or(Value::Null, |n| json!(n)))
            }),
        MySqlColumnType::BigIntUnsigned => row
            .try_get::<Option<u64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n)))
            .or_else(|_| {
                row.try_get::<Option<i64>, _>(i)
                    .map(|v| v.map_or(Value::Null, |n| json!(n)))
            }),
        MySqlColumnType::Float => row
            .try_get::<Option<f32>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n as f64))),
        MySqlColumnType::Double => row
            .try_get::<Option<f64>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| json!(n))),
        MySqlColumnType::Decimal => row
            .try_get::<Option<bigdecimal::BigDecimal>, _>(i)
            .map(|v| v.map_or(Value::Null, |n| Value::String(n.to_string()))),
        MySqlColumnType::Date => row
            .try_get::<Option<chrono::NaiveDate>, _>(i)
            .map(|v| v.map_or(Value::Null, |d| Value::String(d.to_string()))),
        MySqlColumnType::Time => row
            .try_get::<Option<chrono::NaiveTime>, _>(i)
            .map(|v| v.map_or(Value::Null, |t| Value::String(t.to_string()))),
        MySqlColumnType::DateTime => row
            .try_get::<Option<chrono::NaiveDateTime>, _>(i)
            .map(|v| v.map_or(Value::Null, |dt| Value::String(dt.to_string())))
            .or_else(|_| {
                row.try_get::<Option<chrono::DateTime<chrono::Utc>>, _>(i)
                    .map(|v| v.map_or(Value::Null, |dt| Value::String(dt.to_rfc3339())))
            }),
        MySqlColumnType::Json => row
            .try_get::<Option<sqlx::types::Json<serde_json::Value>>, _>(i)
            .map(|v| v.map_or(Value::Null, |j| j.0)),
        MySqlColumnType::Text => row
            .try_get::<Option<String>, _>(i)
            .map(|v| v.map_or(Value::Null, Value::String)),
        MySqlColumnType::Bytes => row
            .try_get::<Option<Vec<u8>>, _>(i)
            .map(|v| v.map_or(Value::Null, bytes_to_json_value)),
        MySqlColumnType::Unknown => return decode_mysql_cell_fallback(row, i),
    };

    res.unwrap_or_else(|_| decode_mysql_cell_fallback(row, i))
}

/// Quote a MySQL identifier (backtick doubled).
/// ` AND `col` <=> ?` for every expected column (NULL-safe equality).
#[must_use]
pub(crate) fn expected_predicates(cols: &[&str]) -> String {
    cols.iter()
        .map(|name| format!(" AND `{}` <=> ?", name.replace('`', "``")))
        .collect()
}

pub(crate) fn quote_ident(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

/// Convert a JSON value to a SQL literal string (for MySQL).
pub(crate) fn json_to_sql_literal(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => "NULL".to_string(),
        serde_json::Value::Bool(b) => {
            if *b {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => format!("'{}'", escape_sql_string(s)),
        serde_json::Value::Array(arr) => format!(
            "'{}'",
            escape_sql_string(&serde_json::to_string(arr).unwrap_or_default())
        ),
        serde_json::Value::Object(obj) => format!(
            "'{}'",
            escape_sql_string(&serde_json::to_string(obj).unwrap_or_default())
        ),
    }
}

/// Escape backslashes and single quotes in SQL strings.
pub(crate) fn escape_sql_string(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "''")
}

pub(crate) fn bind_mysql_value<'q>(
    query: sqlx::query::Query<'q, sqlx::MySql, sqlx::mysql::MySqlArguments>,
    val: &'q serde_json::Value,
) -> sqlx::query::Query<'q, sqlx::MySql, sqlx::mysql::MySqlArguments> {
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
        serde_json::Value::Object(o) => query.bind(serde_json::to_string(o).unwrap_or_default()),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    #[test]
    fn expected_predicates_are_null_safe_and_quoted() {
        assert_eq!(expected_predicates(&[]), "");
        assert_eq!(
            expected_predicates(&["status", "we`ird"]),
            " AND `status` <=> ? AND `we``ird` <=> ?"
        );
    }

    use super::*;

    #[test]
    fn escape_sql_string_escapes_backslashes_and_quotes() {
        assert_eq!(escape_sql_string(r"a\b'c"), r"a\\b''c");
        assert_eq!(escape_sql_string(r"trailing\"), r"trailing\\");
    }

    #[test]
    fn classify_mysql_type_recognizes_binary_and_blob_columns() {
        for ty in [
            "BINARY",
            "VARBINARY",
            "TINYBLOB",
            "BLOB",
            "MEDIUMBLOB",
            "LONGBLOB",
        ] {
            assert_eq!(classify_mysql_type(ty), MySqlColumnType::Bytes);
            assert_eq!(
                classify_mysql_type(&ty.to_lowercase()),
                MySqlColumnType::Bytes
            );
        }
    }

    #[test]
    fn bytes_to_json_value_decodes_utf8_and_hex_fallback() {
        assert_eq!(
            bytes_to_json_value(b"users_table".to_vec()),
            Value::String("users_table".to_string())
        );
        assert_eq!(
            bytes_to_json_value(vec![0xff, 0x00, 0xab]),
            Value::String("0xff00ab".to_string())
        );
    }

    #[tokio::test]
    async fn mysql_driver_resolves_per_operation_namespace_and_active_database() {
        let driver = MysqlDriver::new(
            sqlx::MySqlPool::connect_lazy("mysql://u@localhost/initial_db")
                .expect("lazy mysql pool"),
        );
        assert_eq!(driver.current_namespace().as_deref(), Some("initial_db"));
        assert!(driver.supports_mcp_write_approval());
        assert_eq!(
            driver.qualified_table_in("users", None),
            "`initial_db`.`users`"
        );
        assert_eq!(
            driver.qualified_table_in("users", Some("sales")),
            "`sales`.`users`"
        );
        assert_eq!(
            driver.qualified_table_in("events.v2", Some("sales")),
            "`sales`.`events.v2`"
        );
        assert_eq!(
            driver.qualified_table_in("`sales`.`events.v2`", Some("sales")),
            "`sales`.`events.v2`"
        );
        assert_eq!(
            driver.qualified_table_in("audit.users", None),
            "`audit`.`users`"
        );

        driver.set_active_database("switched_db");
        assert_eq!(driver.current_namespace().as_deref(), Some("switched_db"));
        assert_eq!(
            driver.qualified_table_in("users", None),
            "`switched_db`.`users`"
        );
        assert_eq!(
            driver.qualified_table_in("users", Some("pinned_db")),
            "`pinned_db`.`users`"
        );
        drop(driver);

        // Verify active database state is per-driver instance and never leaks after drop.
        for _ in 0..64 {
            let fresh = MysqlDriver::new(
                sqlx::MySqlPool::connect_lazy("mysql://u@localhost/db_b").expect("lazy mysql pool"),
            );
            assert_eq!(fresh.current_namespace().as_deref(), Some("db_b"));
        }
    }
}
