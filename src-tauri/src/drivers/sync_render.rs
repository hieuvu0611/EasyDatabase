//! Engine-specific schema/data sync script rendering.
//!
//! SQL engines share the `SqlRenderer`-driven generators in `crate::compare`, while
//! document (MongoDB) and key-value (Redis) engines render MQL / Redis commands here.

use std::collections::HashSet;

use serde_json::Value;

use crate::compare::data::generate_sql_data_dml;
use crate::compare::schema::quote_redis_arg;
use crate::compare::schema_ddl::generate_sql_schema_ddl;
use crate::drivers::export_stream::SqlRenderer;
use crate::drivers::sql_render::{MysqlRenderer, PgRenderer};
use crate::model::{
    DataSyncOptions, IndexDiff, SchemaDiffResult, SchemaSyncOptions, TableDataDiff,
};

type ColumnMap = serde_json::Map<String, Value>;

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

fn value_as_plain_str(val: &Value) -> String {
    match val {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn generate_mongo_data_dml(diff: &TableDataDiff, options: &DataSyncOptions) -> String {
    let mut mql = String::new();
    let coll_json = serde_json::to_string(&diff.table_name).unwrap_or_else(|_| "\"\"".to_string());

    for row in &diff.inserts {
        let doc_json = serde_json::to_string(row).unwrap_or_else(|_| "{}".to_string());
        mql.push_str(&format!(
            "db.getCollection({coll_json}).insertOne({doc_json});\n"
        ));
    }

    for row in &diff.updates {
        if row.changed_columns.is_empty() {
            continue;
        }
        let filter_map = if !row.pk_values.is_empty() {
            row.pk_values.clone()
        } else {
            let mut m = ColumnMap::new();
            m.insert(diff.pk_column.clone(), row.pk_value.clone());
            m
        };
        let filter_json = serde_json::to_string(&filter_map).unwrap_or_else(|_| "{}".to_string());
        let set_json = serde_json::json!({ "$set": row.changed_columns }).to_string();
        mql.push_str(&format!(
            "db.getCollection({coll_json}).updateOne({filter_json}, {set_json});\n"
        ));
    }

    if options.include_deletes {
        for (idx, pk_val) in diff.deletes.iter().enumerate() {
            let filter_map = if let Some(m) = diff.delete_keys.get(idx) {
                if !m.is_empty() {
                    m.clone()
                } else {
                    let mut fallback = ColumnMap::new();
                    fallback.insert(diff.pk_column.clone(), pk_val.clone());
                    fallback
                }
            } else {
                let mut fallback = ColumnMap::new();
                fallback.insert(diff.pk_column.clone(), pk_val.clone());
                fallback
            };
            let filter_json =
                serde_json::to_string(&filter_map).unwrap_or_else(|_| "{}".to_string());
            mql.push_str(&format!(
                "db.getCollection({coll_json}).deleteOne({filter_json});\n"
            ));
        }
    }

    mql
}

fn generate_redis_data_dml(diff: &TableDataDiff, options: &DataSyncOptions) -> String {
    let mut script = String::new();
    let quoted_key = quote_redis_arg(&diff.table_name);

    match diff.pk_column.as_str() {
        "Key" => {
            for row in &diff.inserts {
                if let Some(val) = row.get("Value") {
                    script.push_str(&format!(
                        "SET {quoted_key} {}\n",
                        quote_redis_arg(&value_as_plain_str(val))
                    ));
                }
            }
            for upd in &diff.updates {
                if let Some(val) = upd.changed_columns.get("Value") {
                    script.push_str(&format!(
                        "SET {quoted_key} {}\n",
                        quote_redis_arg(&value_as_plain_str(val))
                    ));
                }
            }
            if options.include_deletes && !diff.deletes.is_empty() {
                script.push_str(&format!("DEL {quoted_key}\n"));
            }
        }
        "Field" => {
            for row in &diff.inserts {
                if let (Some(field), Some(val)) = (row.get("Field"), row.get("Value")) {
                    script.push_str(&format!(
                        "HSET {quoted_key} {} {}\n",
                        quote_redis_arg(&value_as_plain_str(field)),
                        quote_redis_arg(&value_as_plain_str(val))
                    ));
                }
            }
            for upd in &diff.updates {
                if let Some(val) = upd.changed_columns.get("Value") {
                    script.push_str(&format!(
                        "HSET {quoted_key} {} {}\n",
                        quote_redis_arg(&value_as_plain_str(&upd.pk_value)),
                        quote_redis_arg(&value_as_plain_str(val))
                    ));
                }
            }
            if options.include_deletes {
                for del_pk in &diff.deletes {
                    script.push_str(&format!(
                        "HDEL {quoted_key} {}\n",
                        quote_redis_arg(&value_as_plain_str(del_pk))
                    ));
                }
            }
        }
        "Member" => {
            let is_zset = diff.inserts.iter().any(|r| r.contains_key("Score"))
                || diff
                    .updates
                    .iter()
                    .any(|u| u.changed_columns.contains_key("Score"));
            if is_zset {
                for row in &diff.inserts {
                    if let (Some(member), Some(score)) = (row.get("Member"), row.get("Score")) {
                        script.push_str(&format!(
                            "ZADD {quoted_key} {} {}\n",
                            value_as_plain_str(score),
                            quote_redis_arg(&value_as_plain_str(member))
                        ));
                    }
                }
                for upd in &diff.updates {
                    if let Some(score) = upd.changed_columns.get("Score") {
                        script.push_str(&format!(
                            "ZADD {quoted_key} {} {}\n",
                            value_as_plain_str(score),
                            quote_redis_arg(&value_as_plain_str(&upd.pk_value))
                        ));
                    }
                }
                if options.include_deletes {
                    for del_pk in &diff.deletes {
                        script.push_str(&format!(
                            "ZREM {quoted_key} {}\n",
                            quote_redis_arg(&value_as_plain_str(del_pk))
                        ));
                    }
                }
            } else {
                for row in &diff.inserts {
                    if let Some(member) = row.get("Member") {
                        script.push_str(&format!(
                            "SADD {quoted_key} {}\n",
                            quote_redis_arg(&value_as_plain_str(member))
                        ));
                    }
                }
                if options.include_deletes {
                    for del_pk in &diff.deletes {
                        script.push_str(&format!(
                            "SREM {quoted_key} {}\n",
                            quote_redis_arg(&value_as_plain_str(del_pk))
                        ));
                    }
                }
            }
        }
        "Index" => {
            for row in &diff.inserts {
                if let Some(val) = row.get("Value") {
                    script.push_str(&format!(
                        "RPUSH {quoted_key} {}\n",
                        quote_redis_arg(&value_as_plain_str(val))
                    ));
                }
            }
            for upd in &diff.updates {
                if let Some(val) = upd.changed_columns.get("Value") {
                    script.push_str(&format!(
                        "LSET {quoted_key} {} {}\n",
                        value_as_plain_str(&upd.pk_value),
                        quote_redis_arg(&value_as_plain_str(val))
                    ));
                }
            }
        }
        _ => {}
    }

    script
}

fn sql_renderer_for_engine(engine: &str) -> &'static dyn SqlRenderer {
    if engine == "mysql" {
        &MysqlRenderer
    } else {
        &PgRenderer
    }
}

#[must_use]
pub fn generate_schema_ddl(diff: &SchemaDiffResult, options: &SchemaSyncOptions) -> String {
    match diff.target_engine.as_str() {
        "mongodb" => generate_mongo_schema_ddl(diff, options),
        "redis" => generate_redis_schema_ddl(diff, options),
        engine => generate_sql_schema_ddl(sql_renderer_for_engine(engine), diff, options),
    }
}

#[must_use]
pub fn generate_data_dml(
    diff: &TableDataDiff,
    target_engine: &str,
    options: &DataSyncOptions,
) -> String {
    match target_engine {
        "mongodb" => generate_mongo_data_dml(diff, options),
        "redis" => generate_redis_data_dml(diff, options),
        engine => generate_sql_data_dml(sql_renderer_for_engine(engine), diff, options),
    }
}
