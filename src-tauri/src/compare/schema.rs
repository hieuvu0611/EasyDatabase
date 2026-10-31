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
mod tests {
    use super::*;
    use crate::model::SchemaSyncOptions;

    #[test]
    fn compare_schemas_retains_equal_tables_and_preserves_column_order() {
        let source = vec![
            TableSchemaInfo {
                table_name: "users".to_string(),
                columns: vec![
                    ColumnInfo {
                        name: "id".to_string(),
                        data_type: "integer".to_string(),
                        nullable: false,
                        is_pk: true,
                    },
                    ColumnInfo {
                        name: "email".to_string(),
                        data_type: "character varying(255)".to_string(),
                        nullable: false,
                        is_pk: false,
                    },
                ],
                indexes: vec![],
                foreign_keys: vec![],
            },
            TableSchemaInfo {
                table_name: "audit_logs".to_string(),
                columns: vec![
                    ColumnInfo {
                        name: "org_id".to_string(),
                        data_type: "integer".to_string(),
                        nullable: false,
                        is_pk: true,
                    },
                    ColumnInfo {
                        name: "log_id".to_string(),
                        data_type: "bigint".to_string(),
                        nullable: false,
                        is_pk: true,
                    },
                ],
                indexes: vec![],
                foreign_keys: vec![],
            },
        ];
        let target = vec![TableSchemaInfo {
            table_name: "users".to_string(),
            columns: vec![
                ColumnInfo {
                    name: "id".to_string(),
                    data_type: "integer".to_string(),
                    nullable: false,
                    is_pk: true,
                },
                ColumnInfo {
                    name: "email".to_string(),
                    data_type: "character varying(255)".to_string(),
                    nullable: false,
                    is_pk: false,
                },
            ],
            indexes: vec![],
            foreign_keys: vec![],
        }];

        let result = compare_schemas(
            source,
            target,
            "postgres".to_string(),
            "postgres".to_string(),
        );

        assert_eq!(result.tables.len(), 2);
        assert_eq!(result.tables[0].name, "audit_logs");
        assert_eq!(result.tables[0].diff_type, "CREATE");
        assert_eq!(result.tables[0].pk_columns, vec!["org_id", "log_id"]);
        assert_eq!(result.tables[0].columns[0].name, "org_id");
        assert_eq!(result.tables[0].columns[1].name, "log_id");

        assert_eq!(result.tables[1].name, "users");
        assert_eq!(result.tables[1].diff_type, "EQUAL");
        assert_eq!(result.tables[1].pk_columns, vec!["id"]);
    }

    #[test]
    fn generate_schema_ddl_respects_include_drops_and_selected_tables() {
        let diff = SchemaDiffResult {
            tables: vec![
                TableDiff {
                    name: "customers".to_string(),
                    diff_type: "CREATE".to_string(),
                    pk_columns: vec!["id".to_string()],
                    columns: vec![
                        ColumnDiff {
                            name: "id".to_string(),
                            diff_type: "ADD".to_string(),
                            old_data_type: None,
                            new_data_type: Some("INTEGER".to_string()),
                            old_nullable: None,
                            new_nullable: Some(false),
                            old_is_pk: None,
                            is_pk: true,
                        },
                        ColumnDiff {
                            name: "name".to_string(),
                            diff_type: "ADD".to_string(),
                            old_data_type: None,
                            new_data_type: Some("VARCHAR(100)".to_string()),
                            old_nullable: None,
                            new_nullable: Some(true),
                            old_is_pk: None,
                            is_pk: false,
                        },
                    ],
                    index_diffs: vec![],
                    fk_diffs: vec![],
                },
                TableDiff {
                    name: "old_log".to_string(),
                    diff_type: "DROP".to_string(),
                    pk_columns: vec![],
                    columns: Vec::new(),
                    index_diffs: vec![],
                    fk_diffs: vec![],
                },
            ],
            source_engine: "postgres".to_string(),
            target_engine: "postgres".to_string(),
        };

        let full_sql = generate_schema_ddl(&diff, &SchemaSyncOptions::default());
        assert!(full_sql.contains("CREATE TABLE \"customers\""));
        assert!(full_sql.contains("PRIMARY KEY (\"id\")"));
        assert!(full_sql.contains("DROP TABLE \"old_log\";"));

        let safe_sql = generate_schema_ddl(
            &diff,
            &SchemaSyncOptions {
                include_drops: false,
                selected_tables: None,
            },
        );
        assert!(safe_sql.contains("CREATE TABLE \"customers\""));
        assert!(!safe_sql.contains("DROP TABLE"));
    }

    #[test]
    fn generate_mongo_and_redis_schema_scripts() {
        let mongo_diff = SchemaDiffResult {
            tables: vec![
                TableDiff {
                    name: "events".to_string(),
                    diff_type: "CREATE".to_string(),
                    pk_columns: vec!["_id".to_string()],
                    columns: vec![],
                    index_diffs: vec![IndexDiff {
                        name: "idx_events_ts".to_string(),
                        diff_type: "ADD".to_string(),
                        old_index: None,
                        new_index: Some(IndexInfo {
                            name: "idx_events_ts".to_string(),
                            columns: "ts: -1".to_string(),
                            is_unique: false,
                            index_type: "compound".to_string(),
                            definition: None,
                        }),
                    }],
                    fk_diffs: vec![],
                },
                TableDiff {
                    name: "legacy".to_string(),
                    diff_type: "DROP".to_string(),
                    pk_columns: vec!["_id".to_string()],
                    columns: vec![],
                    index_diffs: vec![],
                    fk_diffs: vec![],
                },
                TableDiff {
                    name: "evil\").drop(); db.users".to_string(),
                    diff_type: "DROP".to_string(),
                    pk_columns: vec!["_id".to_string()],
                    columns: vec![],
                    index_diffs: vec![],
                    fk_diffs: vec![],
                },
            ],
            source_engine: "mongodb".to_string(),
            target_engine: "mongodb".to_string(),
        };
        let mql = generate_schema_ddl(&mongo_diff, &SchemaSyncOptions::default());
        assert!(mql.contains("db.createCollection(\"events\");"));
        assert!(mql.contains(
            "db.getCollection(\"events\").createIndex({\"ts\":-1}, {\"name\":\"idx_events_ts\",\"unique\":false});"
        ));
        assert!(mql.contains("db.getCollection(\"legacy\").drop();"));
        assert!(mql.contains("db.getCollection(\"evil\\\").drop(); db.users\").drop();"));
        for line in mql.lines().filter(|l| !l.trim().is_empty()) {
            assert!(crate::drivers::mongo_utils::parse_mql(line).is_ok());
        }

        let redis_diff = SchemaDiffResult {
            tables: vec![
                TableDiff {
                    name: "app:ver".to_string(),
                    diff_type: "ALTER".to_string(),
                    pk_columns: vec!["Key".to_string()],
                    columns: vec![ColumnDiff {
                        name: "Value".to_string(),
                        diff_type: "ALTER".to_string(),
                        old_data_type: Some("string_val:\"1.0\"".to_string()),
                        new_data_type: Some("string_val:\"2.0\"".to_string()),
                        old_nullable: Some(false),
                        new_nullable: Some(false),
                        old_is_pk: Some(false),
                        is_pk: false,
                    }],
                    index_diffs: vec![],
                    fk_diffs: vec![],
                },
                TableDiff {
                    name: "old:key".to_string(),
                    diff_type: "DROP".to_string(),
                    pk_columns: vec!["Key".to_string()],
                    columns: vec![],
                    index_diffs: vec![],
                    fk_diffs: vec![],
                },
            ],
            source_engine: "redis".to_string(),
            target_engine: "redis".to_string(),
        };
        let redis_cmds = generate_schema_ddl(&redis_diff, &SchemaSyncOptions::default());
        assert!(redis_cmds.contains("SET \"app:ver\" \"2.0\""));
        assert!(redis_cmds.contains("DEL \"old:key\""));
    }

    #[test]
    fn compare_and_generate_ddl_for_indexes_foreign_keys_and_drop_ordering() {
        let source = vec![TableSchemaInfo {
            table_name: "orders".to_string(),
            columns: vec![
                ColumnInfo {
                    name: "id".to_string(),
                    data_type: "integer".to_string(),
                    nullable: false,
                    is_pk: true,
                },
                ColumnInfo {
                    name: "customer_id".to_string(),
                    data_type: "integer".to_string(),
                    nullable: false,
                    is_pk: false,
                },
            ],
            indexes: vec![IndexInfo {
                name: "idx_orders_customer".to_string(),
                columns: "customer_id".to_string(),
                is_unique: true,
                index_type: "btree".to_string(),
                definition: None,
            }],
            foreign_keys: vec![ForeignKeyInfo {
                name: "fk_orders_customer".to_string(),
                columns: "customer_id".to_string(),
                referenced_table: "customers".to_string(),
                referenced_columns: "id".to_string(),
                on_update: Some("a".to_string()),
                on_delete: Some("c".to_string()),
            }],
        }];

        let target = vec![
            TableSchemaInfo {
                table_name: "orders".to_string(),
                columns: vec![
                    ColumnInfo {
                        name: "id".to_string(),
                        data_type: "integer".to_string(),
                        nullable: false,
                        is_pk: true,
                    },
                    ColumnInfo {
                        name: "customer_id".to_string(),
                        data_type: "integer".to_string(),
                        nullable: false,
                        is_pk: false,
                    },
                ],
                indexes: vec![IndexInfo {
                    name: "idx_orders_old".to_string(),
                    columns: "customer_id".to_string(),
                    is_unique: false,
                    index_type: "btree".to_string(),
                    definition: None,
                }],
                foreign_keys: vec![ForeignKeyInfo {
                    name: "fk_orders_old".to_string(),
                    columns: "customer_id".to_string(),
                    referenced_table: "customers".to_string(),
                    referenced_columns: "id".to_string(),
                    on_update: Some("NO ACTION".to_string()),
                    on_delete: Some("RESTRICT".to_string()),
                }],
            },
            // Parent table alphabetically BEFORE child table ("a_parent" < "z_child")
            TableSchemaInfo {
                table_name: "a_parent".to_string(),
                columns: vec![ColumnInfo {
                    name: "id".to_string(),
                    data_type: "integer".to_string(),
                    nullable: false,
                    is_pk: true,
                }],
                indexes: vec![],
                foreign_keys: vec![],
            },
            TableSchemaInfo {
                table_name: "z_child".to_string(),
                columns: vec![ColumnInfo {
                    name: "parent_id".to_string(),
                    data_type: "integer".to_string(),
                    nullable: false,
                    is_pk: false,
                }],
                indexes: vec![],
                foreign_keys: vec![ForeignKeyInfo {
                    name: "fk_child_parent".to_string(),
                    columns: "parent_id".to_string(),
                    referenced_table: "a_parent".to_string(),
                    referenced_columns: "id".to_string(),
                    on_update: None,
                    on_delete: None,
                }],
            },
        ];

        let diff = compare_schemas(
            source,
            target,
            "postgres".to_string(),
            "postgres".to_string(),
        );

        let orders_diff = diff.tables.iter().find(|t| t.name == "orders").unwrap();
        assert_eq!(orders_diff.diff_type, "ALTER");
        assert_eq!(orders_diff.index_diffs.len(), 2);
        assert_eq!(orders_diff.fk_diffs.len(), 2);

        let ddl = generate_schema_ddl(&diff, &SchemaSyncOptions::default());
        assert!(ddl.contains("ALTER TABLE \"orders\" DROP CONSTRAINT \"fk_orders_old\";"));
        assert!(ddl.contains("DROP INDEX IF EXISTS \"idx_orders_old\";"));
        assert!(ddl.contains(
            "CREATE UNIQUE INDEX \"idx_orders_customer\" ON \"orders\" (\"customer_id\");"
        ));
        assert!(ddl.contains(
            "ALTER TABLE \"orders\" ADD CONSTRAINT \"fk_orders_customer\" FOREIGN KEY (\"customer_id\") REFERENCES \"customers\" (\"id\") ON DELETE CASCADE;"
        ));

        // z_child must be dropped BEFORE a_parent because z_child references a_parent
        let child_drop_pos = ddl.find("DROP TABLE \"z_child\";").unwrap();
        let parent_drop_pos = ddl.find("DROP TABLE \"a_parent\";").unwrap();
        assert!(
            child_drop_pos < parent_drop_pos,
            "Expected child table drop before parent table drop in:\n{ddl}"
        );

        // If only a_parent is selected for drop (z_child not selected), emit a warning comment
        let partial_ddl = generate_schema_ddl(
            &diff,
            &SchemaSyncOptions {
                include_drops: true,
                selected_tables: Some(vec!["a_parent".to_string()]),
            },
        );
        assert!(partial_ddl.contains(
            "-- WARNING: Table \"z_child\" has foreign key \"fk_child_parent\" referencing dropped table \"a_parent\""
        ));
    }

    fn one_table(indexes: Vec<IndexInfo>, fks: Vec<ForeignKeyInfo>) -> Vec<TableSchemaInfo> {
        vec![TableSchemaInfo {
            table_name: "t".to_string(),
            columns: vec![ColumnInfo {
                name: "id".to_string(),
                data_type: "integer".to_string(),
                nullable: false,
                is_pk: true,
            }],
            indexes,
            foreign_keys: fks,
        }]
    }

    fn idx(columns: &str, unique: bool, kind: &str, def: Option<&str>) -> IndexInfo {
        IndexInfo {
            name: "ix".to_string(),
            columns: columns.to_string(),
            is_unique: unique,
            index_type: kind.to_string(),
            definition: def.map(str::to_string),
        }
    }

    #[test]
    fn altered_index_is_neither_dropped_nor_recreated_when_drops_are_off() {
        let diff = compare_schemas(
            one_table(vec![idx("a, b", false, "btree", None)], vec![]),
            one_table(vec![idx("a", false, "btree", None)], vec![]),
            "postgres".to_string(),
            "postgres".to_string(),
        );
        let off = SchemaSyncOptions {
            include_drops: false,
            selected_tables: None,
        };
        let sql = generate_schema_ddl(&diff, &off);
        assert!(!sql.contains("DROP INDEX"), "{sql}");
        assert!(!sql.contains("CREATE INDEX"), "{sql}");
        assert!(sql.contains("-- SKIPPED: index"), "{sql}");

        let on = generate_schema_ddl(&diff, &SchemaSyncOptions::default());
        assert!(
            on.contains("DROP INDEX") && on.contains("CREATE INDEX"),
            "{on}"
        );
    }

    #[test]
    fn altered_foreign_key_is_kept_when_drops_are_off() {
        let fk = |on_delete: &str| ForeignKeyInfo {
            name: "fk".to_string(),
            columns: "id".to_string(),
            referenced_table: "p".to_string(),
            referenced_columns: "id".to_string(),
            on_update: None,
            on_delete: Some(on_delete.to_string()),
        };
        let diff = compare_schemas(
            one_table(vec![], vec![fk("CASCADE")]),
            one_table(vec![], vec![fk("RESTRICT")]),
            "postgres".to_string(),
            "postgres".to_string(),
        );
        let off = SchemaSyncOptions {
            include_drops: false,
            selected_tables: None,
        };
        let sql = generate_schema_ddl(&diff, &off);
        assert!(!sql.contains("DROP CONSTRAINT"), "{sql}");
        assert!(sql.contains("-- SKIPPED: foreign key"), "{sql}");
    }

    #[test]
    fn partial_index_predicate_change_is_detected_and_flagged_manual() {
        let src = idx(
            "a",
            false,
            "btree",
            Some("CREATE INDEX ix ON public.t USING btree (a) WHERE (a > 1)"),
        );
        let tgt = idx(
            "a",
            false,
            "btree",
            Some("CREATE INDEX ix ON t USING btree (a) WHERE (a > 0)"),
        );
        let diff = compare_schemas(
            one_table(vec![src], vec![]),
            one_table(vec![tgt], vec![]),
            "postgres".to_string(),
            "postgres".to_string(),
        );
        assert_eq!(diff.tables[0].index_diffs[0].diff_type, "ALTER");
        let sql = generate_schema_ddl(&diff, &SchemaSyncOptions::default());
        assert!(!sql.contains("DROP INDEX"), "{sql}");
        assert!(sql.contains("sync it manually"), "{sql}");
    }

    #[test]
    fn same_index_in_different_schema_qualification_is_equal() {
        let a = idx(
            "a",
            false,
            "btree",
            Some("CREATE INDEX ix ON s1.t USING btree (a)"),
        );
        let b = idx(
            "a",
            false,
            "btree",
            Some("CREATE INDEX ix ON t USING btree (a)"),
        );
        let diff = compare_schemas(
            one_table(vec![a], vec![]),
            one_table(vec![b], vec![]),
            "postgres".to_string(),
            "postgres".to_string(),
        );
        assert!(diff.tables[0].index_diffs.is_empty());
    }

    #[test]
    fn mongo_index_keys_map_driver_asc_desc_and_prefer_raw_keys() {
        let driver_shaped = idx("email: asc, ts: desc", true, "compound", None);
        let diff = compare_schemas(
            one_table(vec![driver_shaped], vec![]),
            one_table(vec![], vec![]),
            "mongodb".to_string(),
            "mongodb".to_string(),
        );
        let sql = generate_schema_ddl(&diff, &SchemaSyncOptions::default());
        assert!(sql.contains(r#"{"email":1,"ts":-1}"#), "{sql}");

        let raw = idx("body: text", false, "compound", Some(r#"{"body":"text"}"#));
        let diff = compare_schemas(
            one_table(vec![raw], vec![]),
            one_table(vec![], vec![]),
            "mongodb".to_string(),
            "mongodb".to_string(),
        );
        let sql = generate_schema_ddl(&diff, &SchemaSyncOptions::default());
        assert!(sql.contains(r#"{"body":"text"}"#), "{sql}");
    }

    #[test]
    fn altered_index_with_manual_target_is_not_recreated() {
        let src = idx(
            "a",
            false,
            "btree",
            Some("CREATE INDEX ix ON t USING btree (a)"),
        );
        let tgt = idx(
            "a",
            false,
            "btree",
            Some("CREATE INDEX ix ON t USING btree (a) WHERE (a > 0)"),
        );
        let diff = compare_schemas(
            one_table(vec![src], vec![]),
            one_table(vec![tgt], vec![]),
            "postgres".to_string(),
            "postgres".to_string(),
        );
        let sql = generate_schema_ddl(&diff, &SchemaSyncOptions::default());
        assert!(sql.contains("sync it manually"), "{sql}");
        assert!(
            !sql.contains("DROP INDEX") && !sql.contains("CREATE INDEX"),
            "{sql}"
        );
    }

    #[test]
    fn mongo_altered_index_is_skipped_when_drops_are_off() {
        let diff = compare_schemas(
            one_table(vec![idx("a: asc", true, "compound", None)], vec![]),
            one_table(vec![idx("a: asc", false, "compound", None)], vec![]),
            "mongodb".to_string(),
            "mongodb".to_string(),
        );
        let off = SchemaSyncOptions {
            include_drops: false,
            selected_tables: None,
        };
        let mql = generate_schema_ddl(&diff, &off);
        assert!(
            !mql.contains("createIndex") && !mql.contains("dropIndex"),
            "{mql}"
        );
        assert!(mql.contains("// SKIPPED: index"), "{mql}");
        let on = generate_schema_ddl(&diff, &SchemaSyncOptions::default());
        assert!(
            on.contains("dropIndex") && on.contains("createIndex"),
            "{on}"
        );
    }
}
