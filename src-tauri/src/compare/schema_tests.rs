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
    assert!(ddl
        .contains("CREATE UNIQUE INDEX \"idx_orders_customer\" ON \"orders\" (\"customer_id\");"));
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
