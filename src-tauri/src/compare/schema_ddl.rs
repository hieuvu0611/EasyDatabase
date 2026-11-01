use std::collections::{BTreeMap, HashSet};

use crate::drivers::export_stream::SqlRenderer;
pub use crate::drivers::sync_render::generate_schema_ddl;
use crate::model::{
    ForeignKeyDiff, IndexDiff, IndexInfo, SchemaDiffResult, SchemaSyncOptions, TableDiff,
};

use super::schema::{normalize_fk_action, sanitize_dtype};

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
pub(crate) fn generate_sql_schema_ddl(
    renderer: &dyn SqlRenderer,
    diff: &SchemaDiffResult,
    options: &SchemaSyncOptions,
) -> String {
    let mut sql = String::new();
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
                sql.push_str(&renderer.drop_foreign_key_sql(&tbl.name, &fk.name));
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
                sql.push_str(&renderer.drop_index_sql(&tbl.name, &idx.name));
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
                            alter_cmds.extend(renderer.alter_column_clauses(
                                &col.name,
                                &dtype,
                                col.new_nullable.unwrap_or(true),
                                type_changed,
                                null_changed,
                            ));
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
            for other in &diff.tables {
                if dropped_names.contains(other.name.as_str()) {
                    continue;
                }
                let other_selected = is_selected(&other.name);
                for fk in &other.fk_diffs {
                    let refs_dropped = match fk.diff_type.as_str() {
                        "DROP" => {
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
