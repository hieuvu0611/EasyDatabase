use std::collections::{BTreeMap, HashSet};

use serde_json::Value;

use crate::drivers::export_stream::SqlRenderer;
pub use crate::drivers::sync_render::generate_data_dml;
use crate::error::AppError;
use crate::model::{DataSyncOptions, QueryResult, RowUpdateDiff, TableDataDiff};

pub const DATA_COMPARE_ROW_CAP: usize = 50_000;

type ColumnMap = serde_json::Map<String, Value>;

fn row_to_map(columns: &[String], row: &[Value]) -> ColumnMap {
    let mut map = ColumnMap::with_capacity(columns.len());
    for (name, value) in columns.iter().zip(row) {
        if !map.contains_key(name) {
            map.insert(name.clone(), value.clone());
        }
    }
    map
}

fn diff_columns(
    src: &ColumnMap,
    tgt: &ColumnMap,
    pk_set: &HashSet<&str>,
) -> (ColumnMap, ColumnMap) {
    let mut changed = ColumnMap::new();
    let mut old = ColumnMap::new();
    for (k, v) in src {
        if pk_set.contains(k.as_str()) {
            continue;
        }
        match tgt.get(k) {
            Some(tgt_val) if tgt_val != v => {
                changed.insert(k.clone(), v.clone());
                old.insert(k.clone(), tgt_val.clone());
            }
            Some(_) => {}
            None => {
                changed.insert(k.clone(), v.clone());
            }
        }
    }
    (changed, old)
}

fn extract_pk_key_and_map(
    row: &[Value],
    pk_indices: &[(String, usize)],
) -> Result<(String, Value, ColumnMap), AppError> {
    let mut pk_map = ColumnMap::with_capacity(pk_indices.len());
    let mut key_parts = Vec::with_capacity(pk_indices.len());
    for (col_name, idx) in pk_indices {
        let val = row
            .get(*idx)
            .cloned()
            .ok_or_else(|| AppError::new(format!("Missing PK column '{col_name}' in row")))?;
        key_parts.push(val.clone());
        pk_map.insert(col_name.clone(), val);
    }
    let canonical_key = serde_json::to_string(&key_parts)
        .map_err(|e| AppError::new(format!("Failed to serialize PK: {e}")))?;
    let single_or_obj = if key_parts.len() == 1 {
        key_parts.into_iter().next().unwrap_or(Value::Null)
    } else {
        Value::Object(pk_map.clone())
    };
    Ok((canonical_key, single_or_obj, pk_map))
}

pub fn compare_table_data(
    table_name: &str,
    pk_cols: &[String],
    source_data: QueryResult,
    target_data: QueryResult,
    truncated: bool,
) -> Result<TableDataDiff, AppError> {
    let clean_pks: Vec<String> = pk_cols
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if clean_pks.is_empty() {
        return Err(AppError::new(
            "At least one primary key column is required for data comparison",
        ));
    }

    let pk_set: HashSet<&str> = clean_pks.iter().map(String::as_str).collect();

    let mut target_map: BTreeMap<String, (Value, ColumnMap, ColumnMap)> = BTreeMap::new();
    if !target_data.rows.is_empty() {
        let mut tgt_pk_indices = Vec::with_capacity(clean_pks.len());
        for pk in &clean_pks {
            let idx = target_data.column_index(pk).ok_or_else(|| {
                AppError::new(format!(
                    "Missing PK column '{pk}' in target table '{table_name}'"
                ))
            })?;
            tgt_pk_indices.push((pk.clone(), idx));
        }
        for row in &target_data.rows {
            let (key, pk_val, pk_map) = extract_pk_key_and_map(row, &tgt_pk_indices)?;
            target_map.insert(key, (pk_val, pk_map, row_to_map(&target_data.columns, row)));
        }
    }

    let mut inserts = Vec::new();
    let mut updates = Vec::new();
    if !source_data.rows.is_empty() {
        let mut src_pk_indices = Vec::with_capacity(clean_pks.len());
        for pk in &clean_pks {
            let idx = source_data.column_index(pk).ok_or_else(|| {
                AppError::new(format!(
                    "Missing PK column '{pk}' in source table '{table_name}'"
                ))
            })?;
            src_pk_indices.push((pk.clone(), idx));
        }
        for row in &source_data.rows {
            let (key, pk_val, pk_map) = extract_pk_key_and_map(row, &src_pk_indices)?;
            let src_map = row_to_map(&source_data.columns, row);
            match target_map.remove(&key) {
                Some((_, _, tgt_map)) => {
                    let (changed_columns, old_columns) = diff_columns(&src_map, &tgt_map, &pk_set);
                    if !changed_columns.is_empty() {
                        updates.push(RowUpdateDiff {
                            pk_value: pk_val,
                            pk_values: pk_map,
                            changed_columns,
                            old_columns,
                        });
                    }
                }
                None => inserts.push(src_map),
            }
        }
    }

    let mut deletes = Vec::with_capacity(target_map.len());
    let mut delete_keys = Vec::with_capacity(target_map.len());
    for (_, (pk_val, pk_map, _)) in target_map {
        deletes.push(pk_val);
        delete_keys.push(pk_map);
    }

    Ok(TableDataDiff {
        table_name: table_name.to_string(),
        pk_column: clean_pks[0].clone(),
        pk_columns: clean_pks,
        inserts,
        updates,
        deletes,
        delete_keys,
        truncated,
    })
}

fn quote_qualified(renderer: &dyn SqlRenderer, ident: &str) -> String {
    if ident.contains('.') {
        ident
            .split('.')
            .map(|part| renderer.quote_ident(part))
            .collect::<Vec<_>>()
            .join(".")
    } else {
        renderer.quote_ident(ident)
    }
}

fn build_pk_where_clause(
    renderer: &dyn SqlRenderer,
    diff: &TableDataDiff,
    pk_values: &ColumnMap,
    fallback_pk_val: &Value,
) -> String {
    if !pk_values.is_empty() {
        let clauses: Vec<String> = diff
            .pk_columns
            .iter()
            .filter_map(|col| {
                pk_values.get(col).map(|v| {
                    format!(
                        "{} = {}",
                        renderer.quote_ident(col),
                        renderer.transfer_literal(v)
                    )
                })
            })
            .collect();
        if !clauses.is_empty() {
            return clauses.join(" AND ");
        }
    }
    if let Value::Object(obj) = fallback_pk_val {
        let clauses: Vec<String> = obj
            .iter()
            .map(|(k, v)| {
                format!(
                    "{} = {}",
                    renderer.quote_ident(k),
                    renderer.transfer_literal(v)
                )
            })
            .collect();
        if !clauses.is_empty() {
            return clauses.join(" AND ");
        }
    }
    format!(
        "{} = {}",
        renderer.quote_ident(&diff.pk_column),
        renderer.transfer_literal(fallback_pk_val)
    )
}

#[must_use]
pub(crate) fn generate_sql_data_dml(
    renderer: &dyn SqlRenderer,
    diff: &TableDataDiff,
    options: &DataSyncOptions,
) -> String {
    let mut sql = String::new();
    let quoted_table = quote_qualified(renderer, &diff.table_name);

    // 1. INSERTs
    for row in &diff.inserts {
        let mut cols = Vec::with_capacity(row.len());
        let mut vals = Vec::with_capacity(row.len());
        for (k, v) in row {
            cols.push(renderer.quote_ident(k));
            vals.push(renderer.transfer_literal(v));
        }
        if !cols.is_empty() {
            sql.push_str(&format!(
                "INSERT INTO {} ({}) VALUES ({});\n",
                quoted_table,
                cols.join(", "),
                vals.join(", ")
            ));
        }
    }

    // 2. UPDATEs
    for row in &diff.updates {
        let mut sets = Vec::with_capacity(row.changed_columns.len());
        for (k, v) in &row.changed_columns {
            sets.push(format!(
                "{} = {}",
                renderer.quote_ident(k),
                renderer.transfer_literal(v)
            ));
        }
        if !sets.is_empty() {
            let where_clause = build_pk_where_clause(renderer, diff, &row.pk_values, &row.pk_value);
            sql.push_str(&format!(
                "UPDATE {} SET {} WHERE {};\n",
                quoted_table,
                sets.join(", "),
                where_clause
            ));
        }
    }

    // 3. DELETEs
    if options.include_deletes {
        for (idx, pk_val) in diff.deletes.iter().enumerate() {
            let pk_map = diff.delete_keys.get(idx).cloned().unwrap_or_default();
            let where_clause = build_pk_where_clause(renderer, diff, &pk_map, pk_val);
            sql.push_str(&format!(
                "DELETE FROM {} WHERE {};\n",
                quoted_table, where_clause
            ));
        }
    }

    sql
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compare_data_single_pk_and_selective_deletes() {
        let source_data = QueryResult {
            columns: vec!["id".to_string(), "name".to_string(), "age".to_string()],
            rows: vec![
                vec![json!(1), json!("Alice"), json!(25)],
                vec![json!(2), json!("Bob"), json!(31)],
                vec![json!(3), json!("Charlie"), json!(40)],
            ],
            rows_affected: None,
            execution_log: None,
        };

        let target_data = QueryResult {
            columns: vec!["id".to_string(), "name".to_string(), "age".to_string()],
            rows: vec![
                vec![json!(1), json!("Alice"), json!(25)],
                vec![json!(2), json!("Bob"), json!(30)],
                vec![json!(4), json!("Dave"), json!(50)],
            ],
            rows_affected: None,
            execution_log: None,
        };

        let diff = compare_table_data(
            "users",
            &["id".to_string()],
            source_data,
            target_data,
            false,
        )
        .unwrap();

        assert_eq!(diff.inserts.len(), 1);
        assert_eq!(diff.inserts[0]["name"], "Charlie");
        assert_eq!(diff.updates.len(), 1);
        assert_eq!(diff.updates[0].pk_value, json!(2));
        assert_eq!(diff.updates[0].changed_columns["age"], json!(31));
        assert_eq!(diff.deletes, vec![json!(4)]);

        let sql_with_deletes = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
        assert!(sql_with_deletes.contains("DELETE FROM \"users\" WHERE \"id\" = 4;"));

        let sql_no_deletes = generate_data_dml(
            &diff,
            "postgres",
            &DataSyncOptions {
                include_deletes: false,
            },
        );
        assert!(!sql_no_deletes.contains("DELETE FROM"));
    }

    #[test]
    fn compare_data_composite_pk_renders_compound_where_clause() {
        let source_data = QueryResult {
            columns: vec![
                "org_id".to_string(),
                "user_id".to_string(),
                "role".to_string(),
            ],
            rows: vec![
                vec![json!(10), json!(1), json!("admin")],
                vec![json!(10), json!(2), json!("editor")],
            ],
            rows_affected: None,
            execution_log: None,
        };

        let target_data = QueryResult {
            columns: vec![
                "org_id".to_string(),
                "user_id".to_string(),
                "role".to_string(),
            ],
            rows: vec![
                vec![json!(10), json!(1), json!("viewer")],
                vec![json!(10), json!(3), json!("guest")],
            ],
            rows_affected: None,
            execution_log: None,
        };

        let diff = compare_table_data(
            "memberships",
            &["org_id".to_string(), "user_id".to_string()],
            source_data,
            target_data,
            false,
        )
        .unwrap();

        assert_eq!(diff.inserts.len(), 1);
        assert_eq!(diff.updates.len(), 1);
        assert_eq!(diff.deletes.len(), 1);

        let dml = generate_data_dml(&diff, "postgres", &DataSyncOptions::default());
        assert!(dml.contains(
            "UPDATE \"memberships\" SET \"role\" = 'admin' WHERE \"org_id\" = 10 AND \"user_id\" = 1;"
        ));
        assert!(
            dml.contains("DELETE FROM \"memberships\" WHERE \"org_id\" = 10 AND \"user_id\" = 3;")
        );
    }

    #[test]
    fn generate_mongo_and_redis_data_dml() {
        let mongo_src = QueryResult {
            columns: vec!["_id".to_string(), "name".to_string()],
            rows: vec![
                vec![json!("id1"), json!("Alice Updated")],
                vec![json!("id2"), json!("Bob")],
            ],
            rows_affected: None,
            execution_log: None,
        };
        let mongo_tgt = QueryResult {
            columns: vec!["_id".to_string(), "name".to_string()],
            rows: vec![
                vec![json!("id1"), json!("Alice")],
                vec![json!("id3"), json!("Old")],
            ],
            rows_affected: None,
            execution_log: None,
        };
        let mongo_diff =
            compare_table_data("users", &["_id".to_string()], mongo_src, mongo_tgt, false).unwrap();
        let mql = generate_data_dml(&mongo_diff, "mongodb", &DataSyncOptions::default());
        assert!(mql.contains("db.getCollection(\"users\").insertOne("));
        assert!(mql.contains("db.getCollection(\"users\").updateOne({\"_id\":\"id1\"}"));
        assert!(mql.contains("db.getCollection(\"users\").deleteOne({\"_id\":\"id3\"});"));

        // Collection name containing dots and quotes cannot break out of getCollection("...")
        let mut injected_diff = mongo_diff.clone();
        injected_diff.table_name = "evil\").drop(); db.users".to_string();
        let injected_mql =
            generate_data_dml(&injected_diff, "mongodb", &DataSyncOptions::default());
        assert!(injected_mql.contains(
            "db.getCollection(\"evil\\\").drop(); db.users\").deleteOne({\"_id\":\"id3\"});"
        ));
        for line in injected_mql.lines().filter(|l| !l.trim().is_empty()) {
            let parsed = crate::drivers::mongo_utils::parse_mql(line).unwrap();
            match parsed {
                crate::drivers::mongo_utils::MqlOp::Insert { collection, .. }
                | crate::drivers::mongo_utils::MqlOp::UpdateOne { collection, .. }
                | crate::drivers::mongo_utils::MqlOp::DeleteOne { collection, .. } => {
                    assert_eq!(collection, "evil\").drop(); db.users");
                }
                other => panic!("unexpected op: {other:?}"),
            }
        }

        let redis_src = QueryResult {
            columns: vec!["Field".to_string(), "Value".to_string()],
            rows: vec![
                vec![json!("role"), json!("admin")],
                vec![json!("email"), json!("a@b.com")],
            ],
            rows_affected: None,
            execution_log: None,
        };
        let redis_tgt = QueryResult {
            columns: vec!["Field".to_string(), "Value".to_string()],
            rows: vec![
                vec![json!("role"), json!("user")],
                vec![json!("legacy"), json!("1")],
            ],
            rows_affected: None,
            execution_log: None,
        };
        let redis_diff = compare_table_data(
            "user:1",
            &["Field".to_string()],
            redis_src,
            redis_tgt,
            false,
        )
        .unwrap();
        let redis_cmds = generate_data_dml(&redis_diff, "redis", &DataSyncOptions::default());
        assert!(redis_cmds.contains("HSET \"user:1\" \"email\" \"a@b.com\""));
        assert!(redis_cmds.contains("HSET \"user:1\" \"role\" \"admin\""));
        assert!(redis_cmds.contains("HDEL \"user:1\" \"legacy\""));
    }

    #[test]
    fn compare_data_with_empty_source_and_no_columns_is_ok() {
        let empty = QueryResult::default();
        let target = QueryResult {
            columns: vec!["id".to_string()],
            rows: vec![vec![json!(9)]],
            rows_affected: None,
            execution_log: None,
        };
        let diff = compare_table_data("t", &["id".to_string()], empty, target, false).unwrap();
        assert!(diff.inserts.is_empty() && diff.updates.is_empty());
        assert_eq!(diff.deletes, vec![json!(9)]);
    }

    #[test]
    fn rejects_target_rows_without_the_requested_primary_key() {
        let target = QueryResult {
            columns: vec!["other".to_string()],
            rows: vec![vec![json!(9)]],
            ..QueryResult::default()
        };
        assert!(compare_table_data(
            "t",
            &["id".to_string()],
            QueryResult::default(),
            target,
            false
        )
        .is_err());
    }
}
