use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use rand::seq::SliceRandom;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tauri::State;

use crate::error::AppError;
use crate::model::QueryResult;
use crate::state::AppState;

#[path = "mock_values.rs"]
mod mock_values;
use self::mock_values::*;

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct MockColumnConfig {
    pub name: String,
    pub generator_type: String, // "name" | "email" | "phone" | "address" | "uuid" | "timestamp" | "boolean" | "number" | "lorem" | "custom_list" | "custom_range" | "default" | "foreign_key" | "json" | "image_url" | "username" | "ip_address" | "password"
    pub min_value: Option<f64>,
    pub max_value: Option<f64>,
    pub custom_list: Option<Vec<String>>,
    pub null_percentage: Option<u8>, // 0-100
    pub unique: Option<bool>,
    pub date_range: Option<String>,
    pub text_sequence: Option<bool>,
    pub list_sequential: Option<bool>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct MockGenerationOptions {
    pub count: usize,
    pub populate_parents: bool,
    pub locale: Option<String>, // "global" | "vi" | "en"
    pub columns: Vec<MockColumnConfig>,
}

/// Project parent-key rows from `res` onto child FK column names.
fn parent_key_rows(
    res: &QueryResult,
    child_cols: &[String],
    parent_cols: &[String],
) -> Vec<HashMap<String, Value>> {
    let pairs: Vec<(&String, usize)> = child_cols
        .iter()
        .zip(parent_cols)
        .filter_map(|(c, p)| res.column_index(p).map(|idx| (c, idx)))
        .collect();
    res.rows
        .iter()
        .map(|row| {
            pairs
                .iter()
                .filter_map(|(c, idx)| row.get(*idx).map(|v| ((*c).clone(), v.clone())))
                .collect()
        })
        .collect()
}

// Internal recursive function to handle foreign key table generation returning BoxFuture
fn generate_mock_data_internal(
    conn_id: String,
    table: String,
    namespace: Option<String>,
    options: MockGenerationOptions,
    state: AppState,
    depth: usize,
) -> BoxFuture<'static, Result<(), AppError>> {
    async move {
        if depth > 3 {
            return Ok(());
        }

        let driver = state.driver(&conn_id)?;
        // Parent-key and max-PK lookups are SQL; engines without a renderer skip them.
        let renderer = driver.sql_renderer();
        let ns = namespace.as_deref();

        // 1. Describe table
        let db_columns = driver.describe_table_in(ns, &table).await?;

        // 2. Fetch foreign keys
        let fks = driver.list_foreign_keys_in(ns, &table).await.unwrap_or_default();

        // 3. Resolve parent keys.
        let mut fk_parent_rows: HashMap<String, Vec<HashMap<String, Value>>> = HashMap::new();

        for fk in &fks {
            let child_cols: Vec<String> = fk.columns.split(',').map(|s| s.trim().to_string()).collect();
            let parent_cols: Vec<String> = fk.referenced_columns.split(',').map(|s| s.trim().to_string()).collect();

            let Some(renderer) = renderer.as_deref() else {
                continue;
            };
            if child_cols.is_empty() || parent_cols.is_empty() {
                continue;
            }

            // Query parent values
            let parent_cols_quoted: Vec<String> = parent_cols.iter().map(|c| renderer.quote_ident(c)).collect();
            let parent_table_quoted = renderer.qualified_table(ns, &fk.referenced_table);
            let select_sql = format!(
                "SELECT DISTINCT {} FROM {} LIMIT 100",
                parent_cols_quoted.join(", "),
                parent_table_quoted
            );

            let mut parent_rows = Vec::new();
            if let Ok(res) = driver.run_query_in(ns, &select_sql).await {
                parent_rows.extend(parent_key_rows(&res, &child_cols, &parent_cols));
            }

            // If empty and populate_parents is true, recursively generate parent records
            if parent_rows.is_empty() && options.populate_parents {
                let parent_opts = MockGenerationOptions {
                    count: 10,
                    populate_parents: true,
                    locale: options.locale.clone(),
                    columns: vec![],
                };

                let conn_id_clone = conn_id.clone();
                let ref_table = fk.referenced_table.clone();
                let namespace_clone = namespace.clone();
                let state_clone = state.clone();

                if let Err(e) = generate_mock_data_internal(
                    conn_id_clone,
                    ref_table,
                    namespace_clone,
                    parent_opts,
                    state_clone,
                    depth + 1,
                ).await {
                    println!("Failed to recursively generate parent table: {}", e.0);
                }

                // Query parent keys again after recursive populate
                if let Ok(res) = driver.run_query_in(ns, &select_sql).await {
                    parent_rows.extend(parent_key_rows(&res, &child_cols, &parent_cols));
                }
            }

            fk_parent_rows.insert(fk.name.clone(), parent_rows);
        }

        // Determine columns to insert
        let mut column_configs = options.columns.clone();
        if column_configs.is_empty() {
            for col in &db_columns {
                column_configs.push(MockColumnConfig {
                    name: col.name.clone(),
                    generator_type: "default".to_string(),
                    min_value: None,
                    max_value: None,
                    custom_list: None,
                    null_percentage: None,
                    unique: Some(col.is_pk),
                    date_range: None,
                    text_sequence: None,
                    list_sequential: None,
                });
            }
        }

        // Determine starting index for auto-increment keys
        let mut pkey_counters = HashMap::new();
        for col in &db_columns {
            let Some(renderer) = renderer.as_deref() else {
                break;
            };
            if col.is_pk && (col.data_type.to_lowercase().contains("int") || col.data_type.to_lowercase().contains("serial")) {
                let col_quoted = renderer.quote_ident(&col.name);
                let table_quoted = renderer.qualified_table(ns, &table);
                let max_sql = format!(
                    "SELECT {} FROM {} ORDER BY {} DESC LIMIT 1",
                    col_quoted, table_quoted, col_quoted
                );
                let mut start_val = 1;
                if let Ok(res) = driver.run_query_in(ns, &max_sql).await {
                    if let Some(num) = res.cell(0, &col.name).and_then(Value::as_i64) {
                        start_val = num + 1;
                    }
                }
                pkey_counters.insert(col.name.clone(), start_val);
            }
        }

        let mut columns_to_insert = Vec::new();
        for cfg in &column_configs {
            columns_to_insert.push(cfg.name.clone());
        }

        // Generate rows within a boxed local block so `rng` (not Send) is dropped before we await `bulk_insert`
        let generated_rows = {
            let mut rng = rand::thread_rng();
            let locale = options.locale.as_deref().unwrap_or("global");
            let mut unique_cache: HashMap<String, HashSet<String>> = HashMap::new();
            let mut rows = Vec::new();

            for i in 0..options.count {
                let mut temp_row_map: HashMap<String, Value> = HashMap::new();

                // A. Populate foreign key references
                for fk in &fks {
                    let child_cols: Vec<String> = fk.columns.split(',').map(|s| s.trim().to_string()).collect();
                    if let Some(parent_rows) = fk_parent_rows.get(&fk.name) {
                        if !parent_rows.is_empty() {
                            if let Some(chosen_parent_row) = parent_rows.choose(&mut rng) {
                                for (c_col, val) in chosen_parent_row {
                                    temp_row_map.insert(c_col.clone(), val.clone());
                                }
                            }
                        } else {
                            for c_col in &child_cols {
                                if let Some(db_col) = db_columns.iter().find(|c| c.name == *c_col) {
                                    if !db_col.nullable {
                                        return Err(AppError::new(format!(
                                            "Foreign key constraint violation: Column '{}' in table '{}' is NOT NULL, but parent table '{}' has no records.",
                                            c_col, table, fk.referenced_table
                                        )));
                                    }
                                }
                                temp_row_map.insert(c_col.clone(), Value::Null);
                            }
                        }
                    }
                }

                // B. Generate remaining columns
                for cfg in &column_configs {
                    if temp_row_map.contains_key(&cfg.name) {
                        continue;
                    }

                    let db_col = db_columns.iter().find(|c| c.name == cfg.name);
                    let data_type = db_col.map(|c| c.data_type.as_str()).unwrap_or("mixed");

                    let unique_set = unique_cache.entry(cfg.name.clone()).or_default();
                    let counter_val = pkey_counters.get(&cfg.name).copied().unwrap_or(1) + (i as i64);

                    let gen_type = if db_col.is_some() && fks.iter().any(|fk| fk.columns.split(',').map(|s| s.trim()).any(|c| c == cfg.name)) {
                        "foreign_key"
                    } else {
                        cfg.generator_type.as_str()
                    };

                    let is_unique = cfg.unique.unwrap_or(false) || db_col.map(|c| c.is_pk).unwrap_or(false);

                    let val = if gen_type == "foreign_key" {
                        Value::Null
                    } else {
                        generate_value(&cfg.name, data_type, gen_type, cfg, unique_set, counter_val, is_unique, locale)
                    };

                    let is_nullable = db_col.map(|c| c.nullable).unwrap_or(true);
                    let final_val = if val == Value::Null && !is_nullable {
                        let mut dummy_cfg = cfg.clone();
                        dummy_cfg.null_percentage = Some(0);
                        generate_value(&cfg.name, data_type, "default", &dummy_cfg, unique_set, counter_val, is_unique, locale)
                    } else {
                        val
                    };

                    temp_row_map.insert(cfg.name.clone(), final_val);
                }

                // Order the generated values
                let mut row_values = Vec::new();
                for col_name in &columns_to_insert {
                    let val = temp_row_map.get(col_name).cloned().unwrap_or(Value::Null);
                    row_values.push(val);
                }
                rows.push(row_values);
            }
            Ok::<Vec<Vec<Value>>, AppError>(rows)
        }?;

        // 5. Bulk insert
        driver.bulk_insert_in(ns, &table, &columns_to_insert, generated_rows).await?;

        Ok(())
    }.boxed()
}

pub const MAX_MOCK_COUNT: usize = 10_000;

pub fn validate_mock_options(options: &MockGenerationOptions) -> Result<(), AppError> {
    if options.count == 0 || options.count > MAX_MOCK_COUNT {
        return Err(AppError::new(format!(
            "Mock data count must be between 1 and {MAX_MOCK_COUNT}."
        )));
    }
    Ok(())
}

#[tauri::command]
pub async fn generate_mock_data(
    conn_id: String,
    table: String,
    options: MockGenerationOptions,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    validate_mock_options(&options)?;

    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Generating mock data is blocked.",
        ));
    }

    let app_state = state.inner().clone();
    generate_mock_data_internal(conn_id, table, namespace, options, app_state, 0).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_validate_mock_options() {
        let valid = MockGenerationOptions {
            count: 100,
            populate_parents: false,
            locale: None,
            columns: vec![],
        };
        assert!(validate_mock_options(&valid).is_ok());

        let zero = MockGenerationOptions {
            count: 0,
            ..valid.clone()
        };
        assert!(validate_mock_options(&zero).is_err());

        let max = MockGenerationOptions {
            count: MAX_MOCK_COUNT,
            ..valid.clone()
        };
        assert!(validate_mock_options(&max).is_ok());

        let too_many = MockGenerationOptions {
            count: MAX_MOCK_COUNT + 1,
            ..valid
        };
        assert!(validate_mock_options(&too_many).is_err());
    }

    #[test]
    fn parent_key_rows_maps_parent_columns_to_child_names() {
        let res = QueryResult {
            columns: vec!["id".into(), "org_id".into()],
            rows: vec![vec![json!(1), json!(10)], vec![json!(2), json!(20)]],
            rows_affected: None,
            execution_log: None,
        };
        let rows = parent_key_rows(&res, &["user_id".into()], &["id".into()]);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].get("user_id"), Some(&json!(1)));
        assert_eq!(rows[1].get("user_id"), Some(&json!(2)));
    }
}
