use super::*;

impl PostgresDriver {
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_describe_schema_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<Vec<TableSchemaInfo>, AppError> {
        let schema = self.effective_schema(namespace);
        let rows = sqlx::query_as::<_, (String, String, String, bool, bool)>(
            "SELECT
                c.relname::text AS table_name,
                a.attname::text AS column_name,
                format_type(a.atttypid, a.atttypmod) AS data_type,
                NOT a.attnotnull AS is_nullable,
                COALESCE(pk.is_pk, false) AS is_pk
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = c.oid
             LEFT JOIN (
                 SELECT i.indrelid, unnest(i.indkey) AS attnum, true AS is_pk
                 FROM pg_index i
                 WHERE i.indisprimary
             ) pk ON pk.indrelid = c.oid AND pk.attnum = a.attnum
             WHERE n.nspname = $1
               AND c.relkind = 'r'
               AND a.attnum > 0
               AND NOT a.attisdropped
             ORDER BY c.relname, a.attnum",
        )
        .bind(&schema)
        .fetch_all(&self.pool)
        .await?;

        let mut map: std::collections::BTreeMap<String, Vec<ColumnInfo>> =
            std::collections::BTreeMap::new();
        for (table_name, col_name, data_type, nullable, is_pk) in rows {
            map.entry(table_name).or_default().push(ColumnInfo {
                name: col_name,
                data_type,
                nullable,
                is_pk,
            });
        }

        let idx_rows = sqlx::query_as::<_, (String, String, String, bool, String, String)>(
            "SELECT \
               t.relname::text AS table_name, \
               i.relname::text AS index_name, \
               COALESCE( \
                 (SELECT string_agg(pg_get_indexdef(ix.indexrelid, k::int, true), ', ' ORDER BY k) \
                  FROM generate_series(1, ix.indnkeyatts::int) AS k), \
                 pg_get_indexdef(ix.indexrelid) \
               ) AS columns, \
               ix.indisunique, \
               am.amname::text, \
               pg_get_indexdef(ix.indexrelid) AS definition \
             FROM pg_class t \
             JOIN pg_index ix ON t.oid = ix.indrelid \
             JOIN pg_class i  ON i.oid = ix.indexrelid \
             JOIN pg_am am    ON am.oid = i.relam \
             JOIN pg_namespace n ON n.oid = t.relnamespace \
             WHERE n.nspname = $1 AND t.relkind = 'r' AND NOT ix.indisprimary \
               AND NOT EXISTS ( \
                 SELECT 1 FROM pg_constraint c \
                 WHERE c.conindid = ix.indexrelid AND c.contype IN ('u', 'x') \
               ) \
             ORDER BY t.relname, i.relname",
        )
        .bind(&schema)
        .fetch_all(&self.pool)
        .await?;

        let mut index_map: std::collections::HashMap<String, Vec<IndexInfo>> =
            std::collections::HashMap::new();
        for (table_name, name, columns, is_unique, index_type, definition) in idx_rows {
            index_map.entry(table_name).or_default().push(IndexInfo {
                name,
                columns,
                is_unique,
                index_type,
                definition: Some(definition),
            });
        }

        let mut fk_map = self.list_all_foreign_keys_in(namespace).await?;

        Ok(map
            .into_iter()
            .map(|(table_name, columns)| {
                let indexes = index_map.remove(&table_name).unwrap_or_default();
                let mut foreign_keys = fk_map.remove(&table_name).unwrap_or_default();
                foreign_keys.sort_by(|a, b| a.name.cmp(&b.name));
                TableSchemaInfo {
                    table_name,
                    columns,
                    indexes,
                    foreign_keys,
                }
            })
            .collect())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_get_refactor_preview(
        &self,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        self.get_refactor_preview_in(None, table, column, new_name)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_get_refactor_preview_in(
        &self,
        namespace: Option<&str>,
        table: &str,
        column: Option<&str>,
        new_name: &str,
    ) -> Result<RefactorPreview, AppError> {
        let (schema, table_clean) = match namespace.filter(|value| !value.is_empty()) {
            Some(schema) => (schema.to_string(), table),
            None => self.resolve_table_in(table, None),
        };
        let old_target = column.unwrap_or(table_clean);

        // 1. Quét View dependencies từ catalogs
        let view_rows = sqlx::query_as::<_, (String, String)>(
            "SELECT DISTINCT 
                dependent_view.relname AS view_name,
                pg_get_viewdef(dependent_view.oid, true) AS view_definition
             FROM pg_depend dep
             JOIN pg_rewrite re ON dep.objid = re.oid
             JOIN pg_class dependent_view ON re.ev_class = dependent_view.oid
             JOIN pg_class source_table ON dep.refobjid = source_table.oid
             JOIN pg_namespace n ON source_table.relnamespace = n.oid
             WHERE source_table.relname = $1 AND n.nspname = $2",
        )
        .bind(table_clean)
        .bind(&schema)
        .fetch_all(&self.pool)
        .await?;

        // 2. Quét Procedures/Functions dependencies
        let search_pattern = format!("%{}%", old_target);
        let proc_rows = sqlx::query_as::<_, (String, String)>(
            "SELECT p.proname AS procedure_name,
                    pg_get_functiondef(p.oid) AS procedure_definition
             FROM pg_proc p
             JOIN pg_namespace n ON p.pronamespace = n.oid
             WHERE n.nspname = $1 AND CASE WHEN p.prokind <> 'a' THEN pg_get_functiondef(p.oid) ILIKE $2 ELSE false END",
        )
        .bind(&schema)
        .bind(&search_pattern)
        .fetch_all(&self.pool)
        .await?;

        let mut dependencies = Vec::new();
        for (view_name, definition) in view_rows {
            dependencies.push(DependencyInfo {
                object_name: view_name,
                object_type: "View".to_string(),
                old_definition: definition.clone(),
                new_definition: definition,
            });
        }
        for (name, definition) in proc_rows {
            dependencies.push(DependencyInfo {
                object_name: name,
                object_type: "Procedure/Function".to_string(),
                old_definition: definition.clone(),
                new_definition: definition,
            });
        }

        // PostgreSQL tracks view dependencies by object identity across a rename.
        // Rewriting definitions as text or dropping views would destroy dependencies.
        let generated_ddl = if let Some(col) = column {
            format!(
                "ALTER TABLE {}.{} RENAME COLUMN {} TO {};",
                postgres_backup::quote_ident(&schema),
                postgres_backup::quote_ident(table_clean),
                postgres_backup::quote_ident(col),
                postgres_backup::quote_ident(new_name)
            )
        } else {
            format!(
                "ALTER TABLE {}.{} RENAME TO {};",
                postgres_backup::quote_ident(&schema),
                postgres_backup::quote_ident(table_clean),
                postgres_backup::quote_ident(new_name)
            )
        };

        Ok(RefactorPreview {
            dependencies,
            generated_ddl,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_list_indexes(
        &self,
        table: &str,
    ) -> Result<Vec<IndexInfo>, AppError> {
        self.list_indexes_in(None, table).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_list_indexes_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<IndexInfo>, AppError> {
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let rows = sqlx::query_as::<_, (String, String, bool, String, String)>(
            "SELECT \
               i.relname, \
               COALESCE( \
                 (SELECT string_agg(pg_get_indexdef(ix.indexrelid, k::int, true), ', ' ORDER BY k) \
                  FROM generate_series(1, ix.indnkeyatts::int) AS k), \
                 pg_get_indexdef(ix.indexrelid) \
               ) AS columns, \
               ix.indisunique, \
               am.amname, \
               pg_get_indexdef(ix.indexrelid) AS definition \
             FROM pg_class t \
             JOIN pg_index ix ON t.oid = ix.indrelid \
             JOIN pg_class i  ON i.oid = ix.indexrelid \
             JOIN pg_am am    ON am.oid = i.relam \
             JOIN pg_namespace n ON n.oid = t.relnamespace \
             WHERE n.nspname = $1 AND t.relname = $2 AND t.relkind = 'r' \
             ORDER BY i.relname",
        )
        .bind(&schema)
        .bind(table_clean)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(name, columns, is_unique, index_type, definition)| IndexInfo {
                    name,
                    columns,
                    is_unique,
                    index_type,
                    definition: Some(definition),
                },
            )
            .collect())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_list_foreign_keys(
        &self,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, AppError> {
        self.list_foreign_keys_in(None, table).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_list_foreign_keys_in(
        &self,
        namespace: Option<&str>,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, AppError> {
        let (schema, table_clean) = self.resolve_table_in(table, namespace);
        let rows = sqlx::query_as::<_, (String, String, String, String, Option<String>, Option<String>)>(
            "SELECT \
                con.conname, \
                array_to_string(array_agg(att.attname ORDER BY att.attnum), ','), \
                rel2.relname, \
                array_to_string(array_agg(att2.attname ORDER BY att2.attnum), ','), \
                con.confupdtype::text, \
                con.confdeltype::text \
             FROM pg_constraint con \
             JOIN pg_class rel  ON rel.oid = con.conrelid \
             JOIN pg_class rel2 ON rel2.oid = con.confrelid \
             JOIN pg_attribute att  ON att.attrelid = con.conrelid AND att.attnum = ANY(con.conkey) \
             JOIN pg_attribute att2 ON att2.attrelid = con.confrelid AND att2.attnum = ANY(con.confkey) \
                 AND array_position(con.conkey, att.attnum) = array_position(con.confkey, att2.attnum) \
             JOIN pg_namespace n ON n.oid = rel.relnamespace \
             WHERE con.contype = 'f' AND n.nspname = $1 AND rel.relname = $2 \
             GROUP BY con.conname, rel2.relname, con.confupdtype, con.confdeltype"
        )
        .bind(&schema)
        .bind(table_clean)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(name, columns, referenced_table, referenced_columns, on_update, on_delete)| {
                    ForeignKeyInfo {
                        name,
                        columns,
                        referenced_table,
                        referenced_columns,
                        on_update,
                        on_delete,
                    }
                },
            )
            .collect())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_list_all_foreign_keys(
        &self,
    ) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
        self.list_all_foreign_keys_in(None).await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn driver_list_all_foreign_keys_in(
        &self,
        namespace: Option<&str>,
    ) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
        let schema = self.effective_schema(namespace);
        let rows = sqlx::query_as::<
            _,
            (
                String,
                String,
                String,
                String,
                String,
                Option<String>,
                Option<String>,
            ),
        >(
            "SELECT \
                rel.relname::text AS table_name, \
                con.conname::text, \
                array_to_string(array_agg(att.attname ORDER BY att.attnum), ','), \
                rel2.relname::text, \
                array_to_string(array_agg(att2.attname ORDER BY att2.attnum), ','), \
                con.confupdtype::text, \
                con.confdeltype::text \
             FROM pg_constraint con \
             JOIN pg_class rel  ON rel.oid = con.conrelid \
             JOIN pg_class rel2 ON rel2.oid = con.confrelid \
             JOIN pg_attribute att  ON att.attrelid = con.conrelid AND att.attnum = ANY(con.conkey) \
             JOIN pg_attribute att2 ON att2.attrelid = con.confrelid AND att2.attnum = ANY(con.confkey) \
                 AND array_position(con.conkey, att.attnum) = array_position(con.confkey, att2.attnum) \
             JOIN pg_namespace n ON n.oid = rel.relnamespace \
             WHERE con.contype = 'f' AND n.nspname = $1 \
             GROUP BY rel.relname, con.conname, rel2.relname, con.confupdtype, con.confdeltype",
        )
        .bind(&schema)
        .fetch_all(&self.pool)
        .await?;

        let mut map: std::collections::HashMap<String, Vec<ForeignKeyInfo>> =
            std::collections::HashMap::new();
        for (
            table_name,
            name,
            columns,
            referenced_table,
            referenced_columns,
            on_update,
            on_delete,
        ) in rows
        {
            map.entry(table_name).or_default().push(ForeignKeyInfo {
                name,
                columns,
                referenced_table,
                referenced_columns,
                on_update,
                on_delete,
            });
        }
        Ok(map)
    }
}
