use std::collections::{BTreeMap, HashSet};

use crate::model::{
    ColumnDiff, ColumnInfo, ForeignKeyDiff, ForeignKeyInfo, IndexDiff, IndexInfo, SchemaDiffResult,
    TableDiff, TableSchemaInfo,
};

pub use super::schema_ddl::generate_schema_ddl;

#[must_use]
pub fn compare_schemas(
    source_schema: Vec<TableSchemaInfo>,
    target_schema: Vec<TableSchemaInfo>,
    source_engine: String,
    target_engine: String,
) -> SchemaDiffResult {
    let mut source_map: BTreeMap<String, TableSchemaInfo> = source_schema
        .into_iter()
        .map(|t| (t.table_name.clone(), t))
        .collect();
    let mut target_map: BTreeMap<String, TableSchemaInfo> = target_schema
        .into_iter()
        .map(|t| (t.table_name.clone(), t))
        .collect();

    let mut tables = Vec::new();

    for (table_name, src_table) in std::mem::take(&mut source_map) {
        let pk_columns: Vec<String> = src_table
            .columns
            .iter()
            .filter(|c| c.is_pk)
            .map(|c| c.name.clone())
            .collect();

        if let Some(tgt_table) = target_map.remove(&table_name) {
            let col_diffs = compare_columns(&src_table.columns, &tgt_table.columns);
            let index_diffs = compare_indexes(&src_table.indexes, &tgt_table.indexes);
            let fk_diffs = compare_foreign_keys(&src_table.foreign_keys, &tgt_table.foreign_keys);
            let diff_type = if col_diffs.is_empty() && index_diffs.is_empty() && fk_diffs.is_empty()
            {
                "EQUAL".to_string()
            } else {
                "ALTER".to_string()
            };
            tables.push(TableDiff {
                name: table_name,
                diff_type,
                columns: col_diffs,
                pk_columns,
                index_diffs,
                fk_diffs,
            });
        } else {
            let col_diffs = src_table
                .columns
                .into_iter()
                .map(|c| ColumnDiff {
                    name: c.name,
                    diff_type: "ADD".to_string(),
                    old_data_type: None,
                    new_data_type: Some(c.data_type),
                    old_nullable: None,
                    new_nullable: Some(c.nullable),
                    old_is_pk: None,
                    is_pk: c.is_pk,
                })
                .collect();

            let index_diffs = compare_indexes(&src_table.indexes, &[]);
            let fk_diffs = compare_foreign_keys(&src_table.foreign_keys, &[]);

            tables.push(TableDiff {
                name: table_name,
                diff_type: "CREATE".to_string(),
                columns: col_diffs,
                pk_columns,
                index_diffs,
                fk_diffs,
            });
        }
    }

    for (table_name, tgt_table) in target_map {
        let pk_columns = tgt_table
            .columns
            .iter()
            .filter(|c| c.is_pk)
            .map(|c| c.name.clone())
            .collect();
        let index_diffs = compare_indexes(&[], &tgt_table.indexes);
        let fk_diffs = compare_foreign_keys(&[], &tgt_table.foreign_keys);
        tables.push(TableDiff {
            name: table_name,
            diff_type: "DROP".to_string(),
            columns: Vec::new(),
            pk_columns,
            index_diffs,
            fk_diffs,
        });
    }

    tables.sort_by(|a, b| a.name.cmp(&b.name));

    SchemaDiffResult {
        tables,
        source_engine,
        target_engine,
    }
}

fn compare_columns(src_cols: &[ColumnInfo], tgt_cols: &[ColumnInfo]) -> Vec<ColumnDiff> {
    let tgt_by_name: BTreeMap<&str, &ColumnInfo> =
        tgt_cols.iter().map(|c| (c.name.as_str(), c)).collect();
    let src_names: HashSet<&str> = src_cols.iter().map(|c| c.name.as_str()).collect();

    let mut diffs = Vec::new();

    // Preserve source column ordinal order for ADD and ALTER
    for src_col in src_cols {
        if let Some(tgt_col) = tgt_by_name.get(src_col.name.as_str()) {
            let is_redis_tagged =
                src_col.data_type.contains(':') || tgt_col.data_type.contains(':');
            let type_changed = if is_redis_tagged {
                src_col.data_type != tgt_col.data_type
            } else {
                !src_col.data_type.eq_ignore_ascii_case(&tgt_col.data_type)
            };
            let null_changed = src_col.nullable != tgt_col.nullable;
            let pk_changed = src_col.is_pk != tgt_col.is_pk;

            if type_changed || null_changed || pk_changed {
                diffs.push(ColumnDiff {
                    name: src_col.name.clone(),
                    diff_type: "ALTER".to_string(),
                    old_data_type: Some(tgt_col.data_type.clone()),
                    new_data_type: Some(src_col.data_type.clone()),
                    old_nullable: Some(tgt_col.nullable),
                    new_nullable: Some(src_col.nullable),
                    old_is_pk: Some(tgt_col.is_pk),
                    is_pk: src_col.is_pk,
                });
            }
        } else {
            diffs.push(ColumnDiff {
                name: src_col.name.clone(),
                diff_type: "ADD".to_string(),
                old_data_type: None,
                new_data_type: Some(src_col.data_type.clone()),
                old_nullable: None,
                new_nullable: Some(src_col.nullable),
                old_is_pk: None,
                is_pk: src_col.is_pk,
            });
        }
    }

    // Preserve target column ordinal order for DROP
    for tgt_col in tgt_cols {
        if !src_names.contains(tgt_col.name.as_str()) {
            diffs.push(ColumnDiff {
                name: tgt_col.name.clone(),
                diff_type: "DROP".to_string(),
                old_data_type: Some(tgt_col.data_type.clone()),
                new_data_type: None,
                old_nullable: Some(tgt_col.nullable),
                new_nullable: None,
                old_is_pk: Some(tgt_col.is_pk),
                is_pk: tgt_col.is_pk,
            });
        }
    }

    diffs
}

fn is_primary_index(idx: &IndexInfo) -> bool {
    idx.name.eq_ignore_ascii_case("primary")
        || idx.index_type.eq_ignore_ascii_case("primary")
        || idx.name == "_id_"
}

pub(crate) fn normalize_col_list(cols: &str) -> String {
    cols.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_matches('"').trim_matches('`'))
        .collect::<Vec<_>>()
        .join(", ")
}

pub(crate) fn normalize_fk_action(action: Option<&str>) -> Option<String> {
    let raw = action?.trim();
    if raw.is_empty() {
        return None;
    }
    let upper = raw.to_ascii_uppercase();
    match upper.as_str() {
        "A" | "NO ACTION" => Some("NO ACTION".to_string()),
        "R" | "RESTRICT" => Some("RESTRICT".to_string()),
        "C" | "CASCADE" => Some("CASCADE".to_string()),
        "N" | "SET NULL" => Some("SET NULL".to_string()),
        "D" | "SET DEFAULT" => Some("SET DEFAULT".to_string()),
        _ => None,
    }
}

/// Everything after `USING` in a PostgreSQL index definition (access method, key list,
/// INCLUDE, WHERE). Independent of index/table/schema qualification, so a changed predicate
/// is detected without false diffs across schemas. `None` for engines without a definition.
fn index_clauses(idx: &IndexInfo) -> Option<&str> {
    let def = idx.definition.as_deref()?;
    def.split_once(" USING ").map(|(_, rest)| rest.trim())
}

fn compare_indexes(src_indexes: &[IndexInfo], tgt_indexes: &[IndexInfo]) -> Vec<IndexDiff> {
    let src_filtered: Vec<&IndexInfo> = src_indexes
        .iter()
        .filter(|i| !is_primary_index(i))
        .collect();
    let tgt_filtered: Vec<&IndexInfo> = tgt_indexes
        .iter()
        .filter(|i| !is_primary_index(i))
        .collect();

    let tgt_by_name: BTreeMap<&str, &IndexInfo> =
        tgt_filtered.iter().map(|i| (i.name.as_str(), *i)).collect();
    let src_names: HashSet<&str> = src_filtered.iter().map(|i| i.name.as_str()).collect();

    let mut diffs = Vec::new();

    for src_idx in &src_filtered {
        let src_cols = normalize_col_list(&src_idx.columns);
        let normalized_src = IndexInfo {
            name: src_idx.name.clone(),
            columns: src_cols.clone(),
            is_unique: src_idx.is_unique,
            index_type: src_idx.index_type.clone(),
            definition: src_idx.definition.clone(),
        };
        if let Some(tgt_idx) = tgt_by_name.get(src_idx.name.as_str()) {
            let tgt_cols = normalize_col_list(&tgt_idx.columns);
            let cols_changed = !src_cols.eq_ignore_ascii_case(&tgt_cols);
            let unique_changed = src_idx.is_unique != tgt_idx.is_unique;
            let type_changed = !src_idx.index_type.eq_ignore_ascii_case(&tgt_idx.index_type);
            let clauses_changed = index_clauses(src_idx) != index_clauses(tgt_idx);

            if cols_changed || unique_changed || type_changed || clauses_changed {
                let normalized_tgt = IndexInfo {
                    name: tgt_idx.name.clone(),
                    columns: tgt_cols,
                    is_unique: tgt_idx.is_unique,
                    index_type: tgt_idx.index_type.clone(),
                    definition: tgt_idx.definition.clone(),
                };
                diffs.push(IndexDiff {
                    name: src_idx.name.clone(),
                    diff_type: "ALTER".to_string(),
                    old_index: Some(normalized_tgt),
                    new_index: Some(normalized_src),
                });
            }
        } else {
            diffs.push(IndexDiff {
                name: src_idx.name.clone(),
                diff_type: "ADD".to_string(),
                old_index: None,
                new_index: Some(normalized_src),
            });
        }
    }

    for tgt_idx in &tgt_filtered {
        if !src_names.contains(tgt_idx.name.as_str()) {
            let normalized_tgt = IndexInfo {
                name: tgt_idx.name.clone(),
                columns: normalize_col_list(&tgt_idx.columns),
                is_unique: tgt_idx.is_unique,
                index_type: tgt_idx.index_type.clone(),
                definition: tgt_idx.definition.clone(),
            };
            diffs.push(IndexDiff {
                name: tgt_idx.name.clone(),
                diff_type: "DROP".to_string(),
                old_index: Some(normalized_tgt),
                new_index: None,
            });
        }
    }

    diffs
}

fn compare_foreign_keys(
    src_fks: &[ForeignKeyInfo],
    tgt_fks: &[ForeignKeyInfo],
) -> Vec<ForeignKeyDiff> {
    let tgt_by_name: BTreeMap<&str, &ForeignKeyInfo> =
        tgt_fks.iter().map(|fk| (fk.name.as_str(), fk)).collect();
    let src_names: HashSet<&str> = src_fks.iter().map(|fk| fk.name.as_str()).collect();

    let mut diffs = Vec::new();

    for src_fk in src_fks {
        let src_cols = normalize_col_list(&src_fk.columns);
        let src_ref_cols = normalize_col_list(&src_fk.referenced_columns);
        let src_upd = normalize_fk_action(src_fk.on_update.as_deref());
        let src_del = normalize_fk_action(src_fk.on_delete.as_deref());
        let normalized_src = ForeignKeyInfo {
            name: src_fk.name.clone(),
            columns: src_cols.clone(),
            referenced_table: src_fk.referenced_table.clone(),
            referenced_columns: src_ref_cols.clone(),
            on_update: src_upd.clone(),
            on_delete: src_del.clone(),
        };

        if let Some(tgt_fk) = tgt_by_name.get(src_fk.name.as_str()) {
            let tgt_cols = normalize_col_list(&tgt_fk.columns);
            let tgt_ref_cols = normalize_col_list(&tgt_fk.referenced_columns);
            let tgt_upd = normalize_fk_action(tgt_fk.on_update.as_deref());
            let tgt_del = normalize_fk_action(tgt_fk.on_delete.as_deref());

            let cols_changed = !src_cols.eq_ignore_ascii_case(&tgt_cols);
            let ref_table_changed = !src_fk
                .referenced_table
                .eq_ignore_ascii_case(&tgt_fk.referenced_table);
            let ref_cols_changed = !src_ref_cols.eq_ignore_ascii_case(&tgt_ref_cols);
            let upd_changed = src_upd.as_deref().unwrap_or("NO ACTION")
                != tgt_upd.as_deref().unwrap_or("NO ACTION");
            let del_changed = src_del.as_deref().unwrap_or("NO ACTION")
                != tgt_del.as_deref().unwrap_or("NO ACTION");

            if cols_changed || ref_table_changed || ref_cols_changed || upd_changed || del_changed {
                let normalized_tgt = ForeignKeyInfo {
                    name: tgt_fk.name.clone(),
                    columns: tgt_cols,
                    referenced_table: tgt_fk.referenced_table.clone(),
                    referenced_columns: tgt_ref_cols,
                    on_update: tgt_upd,
                    on_delete: tgt_del,
                };
                diffs.push(ForeignKeyDiff {
                    name: src_fk.name.clone(),
                    diff_type: "ALTER".to_string(),
                    old_fk: Some(normalized_tgt),
                    new_fk: Some(normalized_src),
                });
            }
        } else {
            diffs.push(ForeignKeyDiff {
                name: src_fk.name.clone(),
                diff_type: "ADD".to_string(),
                old_fk: None,
                new_fk: Some(normalized_src),
            });
        }
    }

    for tgt_fk in tgt_fks {
        if !src_names.contains(tgt_fk.name.as_str()) {
            let normalized_tgt = ForeignKeyInfo {
                name: tgt_fk.name.clone(),
                columns: normalize_col_list(&tgt_fk.columns),
                referenced_table: tgt_fk.referenced_table.clone(),
                referenced_columns: normalize_col_list(&tgt_fk.referenced_columns),
                on_update: normalize_fk_action(tgt_fk.on_update.as_deref()),
                on_delete: normalize_fk_action(tgt_fk.on_delete.as_deref()),
            };
            diffs.push(ForeignKeyDiff {
                name: tgt_fk.name.clone(),
                diff_type: "DROP".to_string(),
                old_fk: Some(normalized_tgt),
                new_fk: None,
            });
        }
    }

    diffs
}

pub(crate) fn sanitize_dtype(s: Option<&str>) -> String {
    let raw = s.unwrap_or("TEXT").trim();
    if raw.is_empty()
        || raw.contains(';')
        || raw.contains("--")
        || raw.contains("/*")
        || raw.contains('"')
        || raw.contains('\'')
    {
        "TEXT".to_string()
    } else {
        raw.to_string()
    }
}

pub(crate) fn quote_redis_arg(s: &str) -> String {
    format!(
        "\"{}\"",
        s.replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
            .replace('\r', "\\r")
            .replace('\t', "\\t")
    )
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
#[path = "schema_tests.rs"]
mod tests;
