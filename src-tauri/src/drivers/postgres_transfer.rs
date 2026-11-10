//! Preserve PostgreSQL's own type-specific text for generated SQL and data comparison.
use super::*;
use crate::drivers::sql_money::{self, MoneyKind};

#[derive(Clone)]
struct TransferColumn {
    name: String,
    money: Option<MoneyKind>,
    nested: Option<String>,
}

// Track domain, array, composite and range references so nested money is never
// silently emitted using a locale-dependent PostgreSQL literal.
pub(super) const STRUCTURED_TYPE_PATHS_SQL: &str = r#"
    WITH RECURSIVE type_walk(name, oid, seen, route) AS (
        SELECT a.attname::text, a.atttypid, ARRAY[a.atttypid], ''::text
        FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
      UNION ALL
        SELECT w.name, child.oid, w.seen || child.oid, w.route || child.step
        FROM type_walk w
        JOIN pg_catalog.pg_type t ON t.oid = w.oid
        CROSS JOIN LATERAL (
            SELECT t.typbasetype AS oid, 'd'::text AS step WHERE t.typtype = 'd' AND t.typbasetype <> 0
            UNION ALL SELECT t.typelem, 'a' WHERE t.typcategory = 'A' AND t.typelem <> 0
            UNION ALL SELECT a.atttypid, 'c' FROM pg_catalog.pg_attribute a
                WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
            UNION ALL SELECT r.rngsubtype, 'r' FROM pg_catalog.pg_range r
                WHERE r.rngtypid = t.oid OR (pg_catalog.to_jsonb(r)->>'rngmultitypid')::oid = t.oid
        ) child
        WHERE NOT child.oid = ANY(w.seen)
    )
    SELECT w.name, w.route, w.oid = 'pg_catalog.money'::regtype AS is_money
    FROM type_walk w JOIN pg_catalog.pg_type t ON t.oid = w.oid
    WHERE w.oid = 'pg_catalog.money'::regtype
       OR (t.typcategory = 'A' AND w.route LIKE '%c%')
       OR (t.typcategory = 'A' AND w.route LIKE '%a%')
       OR (t.typtype = 'c' AND w.route LIKE '%a%')
"#;

impl PostgresDriver {
    async fn transfer_columns(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<TransferColumn>, AppError> {
        let (schema, clean_table) = self.resolve_table_in(table, namespace);
        let columns = self.describe_exact_table(&schema, clean_table).await?;
        if columns.is_empty() {
            return Err(AppError::new(format!(
                "Cannot read table '{table}': column metadata is unavailable"
            )));
        }
        let paths: Vec<(String, String, bool)> = sqlx::query_as(STRUCTURED_TYPE_PATHS_SQL)
            .bind(&schema)
            .bind(clean_table)
            .fetch_all(&self.pool)
            .await?;
        let mut money_columns = HashMap::new();
        let mut nested_columns = std::collections::HashSet::new();
        for (name, route, is_money) in paths {
            if !is_money {
                continue;
            }
            let arrays = route.chars().filter(|c| *c == 'a').count();
            let is_nested = route.contains(['c', 'r']);
            let unsupported_array = route
                .find('a')
                .is_some_and(|index| route[index + 1..].contains(['c', 'r']));
            let unsupported_range = route
                .find('r')
                .is_some_and(|index| route[index + 1..].contains(['a', 'c', 'r']));
            if arrays > 1 || unsupported_array || unsupported_range {
                return Err(AppError::new(format!(
                    "Cannot safely transfer column '{name}': money nested inside a composite, range or nested array is not supported"
                )));
            }
            if is_nested {
                nested_columns.insert(name);
                continue;
            }
            let kind = if arrays == 0 {
                MoneyKind::Scalar
            } else {
                MoneyKind::Array
            };
            money_columns.insert(name, kind);
        }
        let nested_expressions = if nested_columns.is_empty() {
            HashMap::new()
        } else {
            super::postgres_nested_transfer::expressions(
                &self.pool,
                &schema,
                clean_table,
                &nested_columns,
            )
            .await?
        };
        if nested_expressions.len() != nested_columns.len() {
            return Err(AppError::new(
                "PostgreSQL transfer column metadata changed during inspection",
            ));
        }
        Ok(columns
            .into_iter()
            .map(|column| TransferColumn {
                money: money_columns.get(&column.name).copied(),
                nested: nested_expressions.get(&column.name).cloned(),
                name: column.name,
            })
            .collect())
    }

    fn transfer_select(
        &self,
        namespace: Option<&str>,
        table: &str,
        columns: &[TransferColumn],
    ) -> String {
        let projection = columns
            .iter()
            .map(|column| {
                let quoted = postgres_backup::quote_ident(&column.name);
                if let Some(nested) = &column.nested {
                    return format!("({nested})::text AS {quoted}");
                }
                let cast = match column.money {
                    Some(MoneyKind::Scalar) => "::numeric",
                    Some(MoneyKind::Array) => "::numeric[]",
                    None => "",
                };
                format!("{quoted}{cast}::text AS {quoted}")
            })
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "SELECT {projection} FROM {} AS \"_ed_transfer\"",
            self.qualified_table_sql_in(table, namespace)
        )
    }

    async fn set_transfer_format(conn: &mut sqlx::PgConnection) -> Result<(), AppError> {
        // Transaction-local settings work with transaction poolers and never leak.
        for statement in [
            "SET LOCAL DateStyle = 'ISO, YMD'",
            "SET LOCAL IntervalStyle = 'postgres'",
            "SET LOCAL TimeZone = 'UTC'",
            "SET LOCAL extra_float_digits = 3",
            "SET LOCAL bytea_output = 'hex'",
        ] {
            sqlx::query(statement).execute(&mut *conn).await?;
        }
        Ok(())
    }

    pub(super) async fn stream_table_for_sql(
        &self,
        namespace: Option<&str>,
        table: &str,
        batch_size: usize,
        tx: &ChunkSender,
    ) -> Result<u64, AppError> {
        let names = self.transfer_columns(namespace, table).await?;
        let sql = self.transfer_select(namespace, table, &names);
        let columns: Vec<Arc<str>> = names
            .iter()
            .map(|column| Arc::from(column.name.as_str()))
            .collect();
        // A detached connection closes promptly if the export is cancelled.
        let mut conn = self.pool.acquire().await?.detach();
        let mut transaction = conn.begin_with("BEGIN READ ONLY").await?;
        Self::set_transfer_format(&mut transaction).await?;
        sqlx::query("SET LOCAL statement_timeout = 0")
            .execute(&mut *transaction)
            .await?;
        let mut batcher = RecordBatcher::new(tx, batch_size);
        batcher.send_columns(columns.clone()).await?;
        let mut stream = sqlx::query(&sql).fetch(&mut *transaction);
        while let Some(row) = stream.next().await {
            let row = row?;
            let record = columns
                .iter()
                .enumerate()
                .map(|(i, name)| {
                    row.try_get::<Option<String>, _>(i)
                        .map_err(AppError::from)
                        .and_then(|value| transfer_value(value, &names[i]))
                        .map(|value| (name.clone(), value))
                })
                .collect::<Result<Vec<_>, _>>()?;
            batcher.push(record).await?;
        }
        drop(stream);
        let sent = batcher.finish().await?;
        transaction.rollback().await?;
        conn.close().await?;
        Ok(sent)
    }

    pub(super) async fn fetch_table_for_transfer_compare(
        &self,
        table: &str,
        pk_cols: &[String],
        limit: usize,
    ) -> Result<QueryResult, AppError> {
        if pk_cols.is_empty() {
            return Err(AppError::new(
                "Primary key column is required for data comparison",
            ));
        }
        let transfer_columns = self.transfer_columns(None, table).await?;
        let order_by = pk_cols
            .iter()
            .map(|name| format!("\"_ed_transfer\".{}", postgres_backup::quote_ident(name)))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "{} ORDER BY {order_by} LIMIT {limit}",
            self.transfer_select(None, table, &transfer_columns)
        );
        let mut conn = self.pool.acquire().await?.detach();
        let mut tx = conn.begin_with("BEGIN READ ONLY").await?;
        Self::set_transfer_format(&mut tx).await?;
        let rows = sqlx::query(&sql).fetch_all(&mut *tx).await?;
        let rows = rows
            .iter()
            .map(|row| {
                (0..transfer_columns.len())
                    .map(|i| {
                        row.try_get::<Option<String>, _>(i)
                            .map_err(AppError::from)
                            .and_then(|v| transfer_value(v, &transfer_columns[i]))
                    })
                    .collect::<Result<Vec<_>, _>>()
            })
            .collect::<Result<Vec<_>, _>>()?;
        tx.rollback().await?;
        conn.close().await?;
        Ok(QueryResult {
            columns: transfer_columns
                .into_iter()
                .map(|column| column.name)
                .collect(),
            rows,
            rows_affected: None,
            execution_log: None,
        })
    }
}

fn transfer_value(value: Option<String>, column: &TransferColumn) -> Result<Value, AppError> {
    match (value, column.money, column.nested.is_some()) {
        (None, _, _) => Ok(Value::Null),
        (Some(text), Some(kind), _) => Ok(sql_money::wrap(kind, text)),
        (Some(text), _, true) => serde_json::from_str(&text)
            .map(sql_money::normalize_nested)
            .map_err(|e| {
                AppError::new(format!(
                    "Cannot decode transfer column '{}': {e}",
                    column.name
                ))
            }),
        (Some(text), None, false) => Ok(Value::String(text)),
    }
}
