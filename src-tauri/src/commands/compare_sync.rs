use tauri::State;

use crate::compare::data::{compare_table_data, generate_data_dml, DATA_COMPARE_ROW_CAP};
use crate::compare::schema::{compare_schemas, generate_schema_ddl};
use crate::drivers::split_sql_statements;
use crate::error::AppError;
use crate::model::{
    DataSyncOptions, QueryResult, SchemaDiffResult, SchemaSyncOptions, TableDataDiff,
};
use crate::state::AppState;

fn ensure_supported_engine(engine: &str) -> Result<(), AppError> {
    match engine {
        "postgres" | "mysql" | "mongodb" | "redis" => Ok(()),
        other => Err(AppError::new(format!(
            "Compare & Sync is not supported for engine '{other}'"
        ))),
    }
}

#[tauri::command]
pub async fn compare_db_schemas(
    source_id: String,
    target_id: String,
    state: State<'_, AppState>,
) -> Result<SchemaDiffResult, AppError> {
    let source = state.driver(&source_id)?;
    let target = state.driver(&target_id)?;

    let source_meta = state.db_type(&source_id)?;
    let target_meta = state.db_type(&target_id)?;

    if source_meta != target_meta {
        return Err(AppError::new(
            "Cannot compare databases of different engine types",
        ));
    }
    ensure_supported_engine(&source_meta)?;

    let source_schema = source.describe_schema().await?;
    let target_schema = target.describe_schema().await?;

    Ok(compare_schemas(
        source_schema,
        target_schema,
        source_meta,
        target_meta,
    ))
}

#[tauri::command]
pub async fn generate_schema_sync_script(
    diff: SchemaDiffResult,
    options: Option<SchemaSyncOptions>,
) -> Result<String, AppError> {
    let opts = options.unwrap_or_default();
    Ok(generate_schema_ddl(&diff, &opts))
}

#[tauri::command]
pub async fn compare_db_table_data(
    source_id: String,
    target_id: String,
    table_name: String,
    pk_col: String,
    pk_cols: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<TableDataDiff, AppError> {
    let effective_pks: Vec<String> = match pk_cols {
        Some(cols) if !cols.is_empty() => cols,
        _ if !pk_col.trim().is_empty() => vec![pk_col],
        _ => {
            return Err(AppError::new(
                "Primary key column is required for data comparison",
            ));
        }
    };

    let source = state.driver(&source_id)?;
    let target = state.driver(&target_id)?;
    let source_db_type = state.db_type(&source_id)?;
    let target_db_type = state.db_type(&target_id)?;
    ensure_supported_engine(&source_db_type)?;
    ensure_supported_engine(&target_db_type)?;

    let query_limit = DATA_COMPARE_ROW_CAP;
    let source_res = source
        .fetch_table_for_compare(&table_name, &effective_pks, query_limit)
        .await;
    let target_res = target
        .fetch_table_for_compare(&table_name, &effective_pks, query_limit)
        .await;

    let (source_data, target_data) = match (source_res, target_res) {
        (Ok(s), Ok(t)) => (s, t),
        (Ok(s), Err(_)) => (s, QueryResult::default()),
        (Err(_), Ok(t)) => (QueryResult::default(), t),
        (Err(e), Err(_)) => return Err(e),
    };

    let truncated = source_data.rows.len() >= DATA_COMPARE_ROW_CAP
        || target_data.rows.len() >= DATA_COMPARE_ROW_CAP;

    compare_table_data(
        &table_name,
        &effective_pks,
        source_data,
        target_data,
        truncated,
    )
}

#[tauri::command]
pub async fn generate_data_sync_script(
    diff: TableDataDiff,
    target_engine: String,
    options: Option<DataSyncOptions>,
) -> Result<String, AppError> {
    let opts = options.unwrap_or_default();
    Ok(generate_data_dml(&diff, &target_engine, &opts))
}

#[tauri::command]
pub async fn execute_sync_sql(
    target_id: String,
    sql: String,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&target_id) {
        return Err(AppError::new("Target database is in read-only mode"));
    }
    let target = state.driver(&target_id)?;
    let target_engine = state.db_type(&target_id)?;
    let statements: Vec<String> = if target_engine == "redis" {
        sql.lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#') && !line.starts_with("--"))
            .map(ToString::to_string)
            .collect()
    } else {
        split_sql_statements(&sql)
    };
    if statements.is_empty() {
        return Ok(QueryResult::default());
    }
    target.execute_script(&statements, false, &|_| {}).await?;
    Ok(QueryResult {
        columns: Vec::new(),
        rows: Vec::new(),
        rows_affected: Some(statements.len() as u64),
        execution_log: None,
    })
}
