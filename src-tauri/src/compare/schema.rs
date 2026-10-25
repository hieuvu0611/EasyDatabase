use std::collections::{BTreeMap, HashSet};

use crate::drivers::export_stream::SqlRenderer;
use crate::drivers::sql_render::{MysqlRenderer, PgRenderer};
use crate::model::{
    ColumnDiff, ColumnInfo, SchemaDiffResult, SchemaSyncOptions, TableDiff, TableSchemaInfo,
};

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
            let diff_type = if col_diffs.is_empty() {
                "EQUAL".to_string()
            } else {
                "ALTER".to_string()
            };
            tables.push(TableDiff {
                name: table_name,
                diff_type,
                columns: col_diffs,
                pk_columns,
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

            tables.push(TableDiff {
                name: table_name,
                diff_type: "CREATE".to_string(),
                columns: col_diffs,
                pk_columns,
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
        tables.push(TableDiff {
            name: table_name,
            diff_type: "DROP".to_string(),
            columns: Vec::new(),
            pk_columns,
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

fn sanitize_dtype(s: Option<&str>) -> String {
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

fn decode_redis_tagged(raw: &str, prefix: &str) -> Option<String> {
    let rest = raw.strip_prefix(prefix)?;
    serde_json::from_str::<String>(rest)
        .ok()
        .or_else(|| Some(rest.to_string()))
}

fn generate_mongo_schema_ddl(diff: &SchemaDiffResult, options: &SchemaSyncOptions) -> String {
    let mut mql = String::new();
    let selected_set: Option<HashSet<&str>> = options
        .selected_tables
        .as_ref()
        .map(|list| list.iter().map(String::as_str).collect());

    for tbl in &diff.tables {
        if let Some(ref set) = selected_set {
            if !set.contains(tbl.name.as_str()) {
                continue;
            }
        }
        let coll_json =
            serde_json::to_string(&tbl.name).unwrap_or_else(|_| format!("\"{}\"", tbl.name));
        match tbl.diff_type.as_str() {
            "CREATE" => {
                mql.push_str(&format!("db.createCollection({coll_json});\n"));
            }
            "DROP" => {
                if options.include_drops {
                    mql.push_str(&format!("db.{}.drop();\n", tbl.name));
                }
            }
            "ALTER" => {
                for col in &tbl.columns {
                    if col.name == "_id" {
                        continue;
                    }
                    let field_json = serde_json::to_string(&col.name)
                        .unwrap_or_else(|_| format!("\"{}\"", col.name));
                    match col.diff_type.as_str() {
                        "ADD" => {
                            mql.push_str(&format!(
                                "db.{}.updateMany({{ {field_json}: {{ \"$exists\": false }} }}, {{ \"$set\": {{ {field_json}: null }} }});\n",
                                tbl.name
                            ));
                        }
                        "DROP" if options.include_drops => {
                            mql.push_str(&format!(
                                "db.{}.updateMany({{}}, {{ \"$unset\": {{ {field_json}: \"\" }} }});\n",
                                tbl.name
                            ));
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    mql
}

fn generate_redis_schema_ddl(diff: &SchemaDiffResult, options: &SchemaSyncOptions) -> String {
    let mut script = String::new();
    let selected_set: Option<HashSet<&str>> = options
        .selected_tables
        .as_ref()
        .map(|list| list.iter().map(String::as_str).collect());

    for tbl in &diff.tables {
        if let Some(ref set) = selected_set {
            if !set.contains(tbl.name.as_str()) {
                continue;
            }
        }
        let quoted_key = quote_redis_arg(&tbl.name);

        match tbl.diff_type.as_str() {
            "DROP" => {
                if options.include_drops {
                    script.push_str(&format!("DEL {quoted_key}\n"));
                }
            }
            "CREATE" | "ALTER" => {
                let pk_type_changed = tbl.diff_type == "ALTER"
                    && tbl
                        .columns
                        .iter()
                        .any(|c| c.is_pk && c.diff_type != "EQUAL");
                if pk_type_changed && options.include_drops {
                    script.push_str(&format!("DEL {quoted_key}\n"));
                }

                for col in &tbl.columns {
                    match col.diff_type.as_str() {
                        "ADD" | "ALTER" => {
                            let Some(ref new_dt) = col.new_data_type else {
                                continue;
                            };
                            if let Some(val) = decode_redis_tagged(new_dt, "string_val:") {
                                script.push_str(&format!(
                                    "SET {quoted_key} {}\n",
                                    quote_redis_arg(&val)
                                ));
                            } else if let Some(val) = decode_redis_tagged(new_dt, "hash_field:") {
                                script.push_str(&format!(
                                    "HSET {quoted_key} {} {}\n",
                                    quote_redis_arg(&col.name),
                                    quote_redis_arg(&val)
                                ));
                            } else if new_dt == "set_member" {
                                script.push_str(&format!(
                                    "SADD {quoted_key} {}\n",
                                    quote_redis_arg(&col.name)
                                ));
                            } else if let Some(score) = new_dt.strip_prefix("zset_score:") {
                                script.push_str(&format!(
                                    "ZADD {quoted_key} {} {}\n",
                                    score,
                                    quote_redis_arg(&col.name)
                                ));
                            } else if let Some(val) = decode_redis_tagged(new_dt, "list_item:") {
                                if tbl.diff_type == "CREATE" || col.diff_type == "ADD" {
                                    script.push_str(&format!(
                                        "RPUSH {quoted_key} {}\n",
                                        quote_redis_arg(&val)
                                    ));
                                } else {
                                    script.push_str(&format!(
                                        "LSET {quoted_key} {} {}\n",
                                        col.name,
                                        quote_redis_arg(&val)
                                    ));
                                }
                            }
                        }
                        "DROP" if options.include_drops => {
                            let Some(ref old_dt) = col.old_data_type else {
                                continue;
                            };
                            if old_dt.starts_with("hash_field:") {
                                script.push_str(&format!(
                                    "HDEL {quoted_key} {}\n",
                                    quote_redis_arg(&col.name)
                                ));
                            } else if old_dt == "set_member" {
                                script.push_str(&format!(
                                    "SREM {quoted_key} {}\n",
                                    quote_redis_arg(&col.name)
                                ));
                            } else if old_dt.starts_with("zset_score:") {
                                script.push_str(&format!(
                                    "ZREM {quoted_key} {}\n",
                                    quote_redis_arg(&col.name)
                                ));
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    script
}

#[must_use]
pub fn generate_schema_ddl(diff: &SchemaDiffResult, options: &SchemaSyncOptions) -> String {
    match diff.target_engine.as_str() {
        "mongodb" => return generate_mongo_schema_ddl(diff, options),
        "redis" => return generate_redis_schema_ddl(diff, options),
        _ => {}
    }

    let mut sql = String::new();
    let is_mysql = diff.target_engine == "mysql";
    let renderer: &dyn SqlRenderer = if is_mysql {
        &MysqlRenderer
    } else {
        &PgRenderer
    };
    let selected_set: Option<HashSet<&str>> = options
        .selected_tables
        .as_ref()
        .map(|list| list.iter().map(String::as_str).collect());

    for tbl in &diff.tables {
        if let Some(ref set) = selected_set {
            if !set.contains(tbl.name.as_str()) {
                continue;
            }
        }

        match tbl.diff_type.as_str() {
            "CREATE" => {
                let mut col_defs: Vec<String> = tbl
                    .columns
                    .iter()
                    .map(|c| {
                        let dtype = sanitize_dtype(c.new_data_type.as_deref());
                        let null_str = if c.new_nullable.unwrap_or(true) {
                            "NULL"
                        } else {
                            "NOT NULL"
                        };
                        format!("{} {} {}", renderer.quote_ident(&c.name), dtype, null_str)
                    })
                    .collect();
                let pk_cols: Vec<String> = tbl
                    .columns
                    .iter()
                    .filter(|c| c.is_pk)
                    .map(|c| renderer.quote_ident(&c.name))
                    .collect();
                if !pk_cols.is_empty() {
                    col_defs.push(format!("PRIMARY KEY ({})", pk_cols.join(", ")));
                }
                sql.push_str(&format!(
                    "CREATE TABLE {} (\n  {}\n);\n\n",
                    renderer.quote_ident(&tbl.name),
                    col_defs.join(",\n  ")
                ));
            }
            "DROP" => {
                if options.include_drops {
                    sql.push_str(&format!(
                        "DROP TABLE {};\n\n",
                        renderer.quote_ident(&tbl.name)
                    ));
                }
            }
            "ALTER" => {
                let mut alter_cmds = Vec::new();
                for col in &tbl.columns {
                    match col.diff_type.as_str() {
                        "ADD" => {
                            let dtype = sanitize_dtype(col.new_data_type.as_deref());
                            let null_str = if col.new_nullable.unwrap_or(true) {
                                "NULL"
                            } else {
                                "NOT NULL"
                            };
                            alter_cmds.push(format!(
                                "ADD COLUMN {} {} {}",
                                renderer.quote_ident(&col.name),
                                dtype,
                                null_str
                            ));
                        }
                        "DROP" => {
                            if options.include_drops {
                                alter_cmds.push(format!(
                                    "DROP COLUMN {}",
                                    renderer.quote_ident(&col.name)
                                ));
                            }
                        }
                        "ALTER" => {
                            let dtype = sanitize_dtype(col.new_data_type.as_deref());
                            let type_changed = match (&col.old_data_type, &col.new_data_type) {
                                (Some(old_t), Some(new_t)) => !old_t.eq_ignore_ascii_case(new_t),
                                _ => true,
                            };
                            let null_changed = col.old_nullable != col.new_nullable;

                            if is_mysql {
                                if type_changed || null_changed {
                                    let null_str = if col.new_nullable.unwrap_or(true) {
                                        "NULL"
                                    } else {
                                        "NOT NULL"
                                    };
                                    alter_cmds.push(format!(
                                        "MODIFY COLUMN {} {} {}",
                                        renderer.quote_ident(&col.name),
                                        dtype,
                                        null_str
                                    ));
                                }
                            } else {
                                if type_changed {
                                    alter_cmds.push(format!(
                                        "ALTER COLUMN {} TYPE {}",
                                        renderer.quote_ident(&col.name),
                                        dtype
                                    ));
                                }
                                if null_changed {
                                    if col.new_nullable.unwrap_or(true) {
                                        alter_cmds.push(format!(
                                            "ALTER COLUMN {} DROP NOT NULL",
                                            renderer.quote_ident(&col.name)
                                        ));
                                    } else {
                                        alter_cmds.push(format!(
                                            "ALTER COLUMN {} SET NOT NULL",
                                            renderer.quote_ident(&col.name)
                                        ));
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
                if !alter_cmds.is_empty() {
                    sql.push_str(&format!(
                        "ALTER TABLE {}\n  {};\n\n",
                        renderer.quote_ident(&tbl.name),
                        alter_cmds.join(",\n  ")
                    ));
                }
            }
            _ => {}
        }
    }
    sql
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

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
                },
                TableDiff {
                    name: "old_log".to_string(),
                    diff_type: "DROP".to_string(),
                    pk_columns: vec![],
                    columns: Vec::new(),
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
                },
                TableDiff {
                    name: "legacy".to_string(),
                    diff_type: "DROP".to_string(),
                    pk_columns: vec!["_id".to_string()],
                    columns: vec![],
                },
            ],
            source_engine: "mongodb".to_string(),
            target_engine: "mongodb".to_string(),
        };
        let mql = generate_schema_ddl(&mongo_diff, &SchemaSyncOptions::default());
        assert!(mql.contains("db.createCollection(\"events\");"));
        assert!(mql.contains("db.legacy.drop();"));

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
                },
                TableDiff {
                    name: "old:key".to_string(),
                    diff_type: "DROP".to_string(),
                    pk_columns: vec!["Key".to_string()],
                    columns: vec![],
                },
            ],
            source_engine: "redis".to_string(),
            target_engine: "redis".to_string(),
        };
        let redis_cmds = generate_schema_ddl(&redis_diff, &SchemaSyncOptions::default());
        assert!(redis_cmds.contains("SET \"app:ver\" \"2.0\""));
        assert!(redis_cmds.contains("DEL \"old:key\""));
    }
}
