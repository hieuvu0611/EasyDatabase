use std::collections::{BTreeMap, HashSet};

use crate::drivers::export_stream::SqlRenderer;
use crate::drivers::sql_render::{MysqlRenderer, PgRenderer};
use crate::model::{
    ForeignKeyDiff, IndexDiff, IndexInfo, SchemaDiffResult, SchemaSyncOptions, TableDiff,
};

use super::schema::{normalize_fk_action, quote_redis_arg, sanitize_dtype};

fn decode_redis_tagged(raw: &str, prefix: &str) -> Option<String> {
    let rest = raw.strip_prefix(prefix)?;
    serde_json::from_str::<String>(rest)
        .ok()
        .or_else(|| Some(rest.to_string()))
}

fn mongo_index_keys_json(cols_raw: &str) -> String {
    let mut map = serde_json::Map::new();
    for part in cols_raw.split(',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some((field, dir_raw)) = trimmed.split_once(':') {
            let field_clean = field.trim().trim_matches('"').trim_matches('\'');
            let dir_clean = dir_raw.trim();
            if let Ok(num) = dir_clean.parse::<i32>() {
                map.insert(field_clean.to_string(), serde_json::json!(num));
            } else if dir_clean.eq_ignore_ascii_case("asc") {
                map.insert(field_clean.to_string(), serde_json::json!(1));
            } else if dir_clean.eq_ignore_ascii_case("desc") {
                map.insert(field_clean.to_string(), serde_json::json!(-1));
            } else {
                map.insert(
                    field_clean.to_string(),
                    serde_json::json!(dir_clean.trim_matches('"').trim_matches('\'')),
                );
            }
        } else {
            let field_clean = trimmed.trim_matches('"').trim_matches('\'');
            map.insert(field_clean.to_string(), serde_json::json!(1));
        }
    }
    serde_json::Value::Object(map).to_string()
}

fn format_mongo_create_index(coll_json: &str, idx: &IndexDiff) -> Option<String> {
    let new_idx = idx.new_index.as_ref()?;
    let cols = new_idx.columns.trim();
    if cols.is_empty() {
        return None;
    }
    // Prefer the raw key document the driver captured; fall back to the display text.
    let keys_json = new_idx
        .definition
        .as_deref()
        .and_then(|d| serde_json::from_str::<serde_json::Value>(d).ok())
        .filter(serde_json::Value::is_object)
        .map(|v| v.to_string())
        .unwrap_or_else(|| mongo_index_keys_json(cols));
    let opts_json = serde_json::json!({
        "name": idx.name,
        "unique": new_idx.is_unique,
    })
    .to_string();
    Some(format!(
        "db.getCollection({coll_json}).createIndex({keys_json}, {opts_json});\n"
    ))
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
                for idx in &tbl.index_diffs {
                    if idx.diff_type == "ADD" {
                        if let Some(stmt) = format_mongo_create_index(&coll_json, idx) {
                            mql.push_str(&stmt);
                        }
                    }
                }
            }
            "DROP" => {
                if options.include_drops {
                    mql.push_str(&format!("db.getCollection({coll_json}).drop();\n"));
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
                                "db.getCollection({coll_json}).updateMany({{ {field_json}: {{ \"$exists\": false }} }}, {{ \"$set\": {{ {field_json}: null }} }});\n"
                            ));
                        }
                        "DROP" if options.include_drops => {
                            mql.push_str(&format!(
                                "db.getCollection({coll_json}).updateMany({{}}, {{ \"$unset\": {{ {field_json}: \"\" }} }});\n"
                            ));
                        }
                        _ => {}
                    }
                }
                for idx in &tbl.index_diffs {
                    let idx_name_json = serde_json::to_string(&idx.name)
                        .unwrap_or_else(|_| format!("\"{}\"", idx.name));
                    match idx.diff_type.as_str() {
                        "DROP" if options.include_drops => {
                            mql.push_str(&format!(
                                "db.getCollection({coll_json}).dropIndex({idx_name_json});\n"
                            ));
                        }
                        "ALTER" if !options.include_drops => {
                            mql.push_str(&format!(
                                "// SKIPPED: index {idx_name_json} on {coll_json} differs (Include drops is off)\n"
                            ));
                        }
                        "ALTER" => {
                            mql.push_str(&format!(
                                "db.getCollection({coll_json}).dropIndex({idx_name_json});\n"
                            ));
                            if let Some(stmt) = format_mongo_create_index(&coll_json, idx) {
                                mql.push_str(&stmt);
                            }
                        }
                        "ADD" => {
                            if let Some(stmt) = format_mongo_create_index(&coll_json, idx) {
                                mql.push_str(&stmt);
                            }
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

fn quote_column_csv(renderer: &dyn SqlRenderer, cols_csv: &str) -> String {
    cols_csv
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|col| {
            let unquoted = col.trim_matches('"').trim_matches('`');
            renderer.quote_ident(unquoted)
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// True when an index cannot be faithfully re-created from `columns` + `is_unique`
/// (expressions, prefix lengths, INCLUDE/partial clauses, non-btree access methods).
fn needs_manual_index(idx: &IndexInfo) -> bool {
    let kind = idx.index_type.to_ascii_lowercase();
    let definition = idx.definition.as_deref().unwrap_or("");
    idx.columns.contains('(')
        || definition.contains(" WHERE ")
        || definition.contains(" INCLUDE ")
        || !matches!(kind.as_str(), "btree" | "hash" | "")
}

/// An ALTER where either side cannot be re-created automatically: neither the phase-1 drop
/// nor the phase-2 create may run, otherwise the old index is kept and a duplicate is created.
fn is_manual_alter(idx: &IndexDiff) -> bool {
    idx.diff_type == "ALTER"
        && [&idx.old_index, &idx.new_index]
            .into_iter()
            .flatten()
            .any(needs_manual_index)
}

fn manual_index_comment(
    renderer: &dyn SqlRenderer,
    table_name: &str,
    idx: &IndexDiff,
    reason: &str,
) -> String {
    format!(
        "-- WARNING: index {} on {} {reason}; sync it manually\n\n",
        renderer.quote_ident(&idx.name),
        renderer.quote_ident(table_name)
    )
}

fn format_create_index_sql(
    renderer: &dyn SqlRenderer,
    table_name: &str,
    idx: &IndexDiff,
) -> Option<String> {
    let new_idx = idx.new_index.as_ref()?;
    let raw_cols = new_idx.columns.trim();
    if raw_cols.is_empty() {
        return None;
    }
    if needs_manual_index(new_idx) {
        return Some(manual_index_comment(
            renderer,
            table_name,
            idx,
            "uses expressions, prefixes, INCLUDE/WHERE or a non-btree method and cannot be created automatically",
        ));
    }
    let quoted_cols = quote_column_csv(renderer, raw_cols);
    if quoted_cols.is_empty() {
        return None;
    }
    let unique_kw = if new_idx.is_unique { "UNIQUE " } else { "" };
    Some(format!(
        "CREATE {}INDEX {} ON {} ({});\n\n",
        unique_kw,
        renderer.quote_ident(&idx.name),
        renderer.quote_ident(table_name),
        quoted_cols
    ))
}

fn format_add_fk_sql(
    renderer: &dyn SqlRenderer,
    table_name: &str,
    fk: &ForeignKeyDiff,
) -> Option<String> {
    let new_fk = fk.new_fk.as_ref()?;
    let cols = quote_column_csv(renderer, &new_fk.columns);
    let ref_table = new_fk.referenced_table.trim();
    let ref_cols = quote_column_csv(renderer, &new_fk.referenced_columns);
    if cols.is_empty() || ref_table.is_empty() || ref_cols.is_empty() {
        return None;
    }

    let mut clause = format!(
        "ALTER TABLE {} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
        renderer.quote_ident(table_name),
        renderer.quote_ident(&fk.name),
        cols,
        renderer.quote_ident(ref_table),
        ref_cols
    );

    if let Some(del_rule) = normalize_fk_action(new_fk.on_delete.as_deref()) {
        if del_rule != "NO ACTION" {
            clause.push_str(&format!(" ON DELETE {del_rule}"));
        }
    }
    if let Some(upd_rule) = normalize_fk_action(new_fk.on_update.as_deref()) {
        if upd_rule != "NO ACTION" {
            clause.push_str(&format!(" ON UPDATE {upd_rule}"));
        }
    }
    clause.push_str(";\n\n");
    Some(clause)
}

/// Order dropped tables so child tables (which have foreign keys referencing
/// parent tables) are dropped BEFORE the parent tables they depend on.
fn order_drop_tables<'a>(drop_tables: &[&'a TableDiff]) -> Vec<&'a TableDiff> {
    if drop_tables.len() <= 1 {
        return drop_tables.to_vec();
    }

    let by_name: BTreeMap<&str, &'a TableDiff> =
        drop_tables.iter().map(|t| (t.name.as_str(), *t)).collect();
    // Child -> Parents it references (within `drop_tables`)
    let mut deps: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for tbl in drop_tables {
        let mut parents = Vec::new();
        for fk in &tbl.fk_diffs {
            let parent = fk
                .old_fk
                .as_ref()
                .map(|f| f.referenced_table.as_str())
                .or_else(|| fk.new_fk.as_ref().map(|f| f.referenced_table.as_str()));
            if let Some(p) = parent {
                if p != tbl.name && by_name.contains_key(p) && !parents.contains(&p) {
                    parents.push(p);
                }
            }
        }
        deps.insert(tbl.name.as_str(), parents);
    }

    // We want child before parent: a table can be emitted once all tables that
    // reference it (its children) have been emitted.
    let mut remaining: BTreeMap<&str, &'a TableDiff> = by_name;
    let mut ordered = Vec::with_capacity(drop_tables.len());

    while !remaining.is_empty() {
        let ready = remaining.keys().copied().find(|&candidate| {
            // No other remaining table has `candidate` as a parent
            !remaining.keys().any(|&other| {
                other != candidate
                    && deps
                        .get(other)
                        .is_some_and(|parents| parents.contains(&candidate))
            })
        });

        let next_name = ready.unwrap_or_else(|| {
            // Cycle fallback: deterministic alphabetical pick
            remaining.keys().copied().next().unwrap_or_default()
        });
        if let Some(tbl) = remaining.remove(next_name) {
            ordered.push(tbl);
        }
    }

    ordered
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

    let is_selected =
        |name: &str| -> bool { selected_set.as_ref().is_none_or(|set| set.contains(name)) };

    // Phase 1: Drop removed/altered foreign keys and secondary indexes on selected ALTER tables
    for tbl in &diff.tables {
        if !is_selected(&tbl.name) || tbl.diff_type != "ALTER" {
            continue;
        }
        for fk in &tbl.fk_diffs {
            // ALTER = drop + re-add, so it is only safe when drops are allowed.
            let should_drop =
                options.include_drops && matches!(fk.diff_type.as_str(), "ALTER" | "DROP");
            if fk.diff_type == "ALTER" && !options.include_drops {
                sql.push_str(&format!(
                    "-- SKIPPED: foreign key {} on {} differs (Include drops is off)\n\n",
                    renderer.quote_ident(&fk.name),
                    renderer.quote_ident(&tbl.name)
                ));
            }
            if should_drop {
                if is_mysql {
                    sql.push_str(&format!(
                        "ALTER TABLE {} DROP FOREIGN KEY {};\n\n",
                        renderer.quote_ident(&tbl.name),
                        renderer.quote_ident(&fk.name)
                    ));
                } else {
                    sql.push_str(&format!(
                        "ALTER TABLE {} DROP CONSTRAINT {};\n\n",
                        renderer.quote_ident(&tbl.name),
                        renderer.quote_ident(&fk.name)
                    ));
                }
            }
        }
        for idx in &tbl.index_diffs {
            if is_manual_alter(idx) {
                sql.push_str(&manual_index_comment(
                    renderer,
                    &tbl.name,
                    idx,
                    "differs and cannot be re-created automatically",
                ));
                continue;
            }
            // ALTER = drop + re-create, so it is only safe when drops are allowed.
            let should_drop =
                options.include_drops && matches!(idx.diff_type.as_str(), "ALTER" | "DROP");
            if idx.diff_type == "ALTER" && !options.include_drops {
                sql.push_str(&format!(
                    "-- SKIPPED: index {} on {} differs (Include drops is off)\n\n",
                    renderer.quote_ident(&idx.name),
                    renderer.quote_ident(&tbl.name)
                ));
            }
            if should_drop {
                if is_mysql {
                    sql.push_str(&format!(
                        "DROP INDEX {} ON {};\n\n",
                        renderer.quote_ident(&idx.name),
                        renderer.quote_ident(&tbl.name)
                    ));
                } else {
                    sql.push_str(&format!(
                        "DROP INDEX IF EXISTS {};\n\n",
                        renderer.quote_ident(&idx.name)
                    ));
                }
            }
        }
    }

    // Phase 2: CREATE TABLE, ALTER TABLE (columns + new/altered indexes), and ordered DROP TABLE
    let mut pending_drops: Vec<&TableDiff> = Vec::new();

    for tbl in &diff.tables {
        if !is_selected(&tbl.name) {
            continue;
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
                for idx in &tbl.index_diffs {
                    if idx.diff_type == "ADD" {
                        if let Some(stmt) = format_create_index_sql(renderer, &tbl.name, idx) {
                            sql.push_str(&stmt);
                        }
                    }
                }
            }
            "DROP" => {
                if options.include_drops {
                    pending_drops.push(tbl);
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
                for idx in &tbl.index_diffs {
                    let should_create = idx.diff_type == "ADD"
                        || (idx.diff_type == "ALTER"
                            && options.include_drops
                            && !is_manual_alter(idx));
                    if should_create {
                        if let Some(stmt) = format_create_index_sql(renderer, &tbl.name, idx) {
                            sql.push_str(&stmt);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if !pending_drops.is_empty() {
        let dropped_names: HashSet<&str> = pending_drops.iter().map(|t| t.name.as_str()).collect();
        let ordered_drops = order_drop_tables(&pending_drops);

        for tbl in ordered_drops {
            // Warn if any unselected table or remaining table still has an FK referencing `tbl.name`
            for other in &diff.tables {
                if dropped_names.contains(other.name.as_str()) {
                    continue;
                }
                let other_selected = is_selected(&other.name);
                for fk in &other.fk_diffs {
                    let refs_dropped = match fk.diff_type.as_str() {
                        "DROP" => {
                            // If `other` is not selected or `include_drops` is false, this FK won't be dropped
                            (!other_selected || !options.include_drops)
                                && fk.old_fk.as_ref().map(|f| f.referenced_table.as_str())
                                    == Some(tbl.name.as_str())
                        }
                        "ADD" | "ALTER" | "EQUAL" => {
                            fk.new_fk.as_ref().map(|f| f.referenced_table.as_str())
                                == Some(tbl.name.as_str())
                        }
                        _ => false,
                    };
                    if refs_dropped {
                        sql.push_str(&format!(
                            "-- WARNING: Table {} has foreign key {} referencing dropped table {}\n",
                            renderer.quote_ident(&other.name),
                            renderer.quote_ident(&fk.name),
                            renderer.quote_ident(&tbl.name)
                        ));
                    }
                }
            }
            sql.push_str(&format!(
                "DROP TABLE {};\n\n",
                renderer.quote_ident(&tbl.name)
            ));
        }
    }

    // Phase 3: Add new/altered foreign keys on selected CREATE and ALTER tables
    for tbl in &diff.tables {
        if !is_selected(&tbl.name) || (tbl.diff_type != "CREATE" && tbl.diff_type != "ALTER") {
            continue;
        }
        for fk in &tbl.fk_diffs {
            let should_add = fk.diff_type == "ADD"
                || (fk.diff_type == "ALTER"
                    && (tbl.diff_type == "CREATE" || options.include_drops));
            if should_add {
                if let Some(stmt) = format_add_fk_sql(renderer, &tbl.name, fk) {
                    sql.push_str(&stmt);
                }
            }
        }
    }

    sql
}
