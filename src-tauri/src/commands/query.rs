use crate::{
    error::AppError,
    model::{
        BatchEditInput, DeleteDocumentInput, InsertDocumentInput, QueryResult,
        ReplaceDocumentInput, UpdateDocumentInput,
    },
    state::AppState,
};
use tauri::State;

#[tauri::command]
pub async fn run_query(
    conn_id: String,
    sql: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        let engine = state.db_type(&conn_id)?;
        if !crate::drivers::is_read_only_query(&engine, &sql) {
            return Err(AppError::new(
                "Database connection is in Read-Only mode. Modify/Delete operations are blocked.",
            ));
        }
    }
    state
        .driver(&conn_id)?
        .run_query_in(namespace.as_deref(), &sql)
        .await
}

/// Always enforces read-only classification, regardless of the connection's
/// read-only flag. Used by agent read tools so "read" is decided by the backend.
#[tauri::command]
pub async fn run_read_only_query(
    conn_id: String,
    sql: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    let engine = state.db_type(&conn_id)?;
    if !crate::drivers::is_read_only_query(&engine, &sql) {
        return Err(AppError::new(
            "Statement is not read-only. Use the write tool for INSERT/UPDATE/DELETE/DDL.",
        ));
    }
    state
        .driver(&conn_id)?
        .run_read_only_query_in(namespace.as_deref(), &sql)
        .await
}

/// Execution plan of a read statement (agent adapter; same planning service as the MCP tool).
/// Statements that could write are refused, and the plan itself runs read-only.
#[tauri::command]
pub async fn explain_query(
    conn_id: String,
    sql: String,
    analyze: bool,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    let engine = state.db_type(&conn_id)?;
    let driver = state.driver(&conn_id)?;
    let plan =
        crate::agent_actions::explain::plan_explain(driver.as_ref(), &engine, &sql, analyze)?;
    if !plan.allowed_for_agent() {
        return Err(AppError::new(
            "Only read statements can be explained here. Use the write tool for anything else.",
        ));
    }
    driver
        .run_read_only_query_in(namespace.as_deref(), &plan.explain_sql)
        .await
}

#[tauri::command]
pub async fn apply_batch_edits(
    conn_id: String,
    input: BatchEditInput,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Batch edits are blocked.",
        ));
    }
    state.driver(&conn_id)?.apply_batch_edits(input).await
}

#[tauri::command]
pub async fn count_rows(
    conn_id: String,
    table: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<u64, AppError> {
    state
        .driver(&conn_id)?
        .count_rows_in(namespace.as_deref(), &table)
        .await
}

#[tauri::command]
pub async fn insert_document(
    conn_id: String,
    input: InsertDocumentInput,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Inserting documents is blocked.",
        ));
    }
    state.driver(&conn_id)?.insert_document(input).await
}

#[tauri::command]
pub async fn update_documents(
    conn_id: String,
    input: UpdateDocumentInput,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Updating documents is blocked.",
        ));
    }
    state.driver(&conn_id)?.update_documents(input).await
}

#[tauri::command]
pub async fn delete_documents(
    conn_id: String,
    input: DeleteDocumentInput,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Deleting documents is blocked.",
        ));
    }
    state.driver(&conn_id)?.delete_documents(input).await
}

#[tauri::command]
pub async fn replace_document(
    conn_id: String,
    input: ReplaceDocumentInput,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Replacing documents is blocked.",
        ));
    }
    state.driver(&conn_id)?.replace_document(input).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn query_collection(
    conn_id: String,
    collection: String,
    filter_json: String,
    project_json: Option<String>,
    sort_json: Option<String>,
    sort_field: Option<String>,
    sort_asc: bool,
    limit: i64,
    skip: u64,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    state
        .driver(&conn_id)?
        .query_collection_in(
            namespace.as_deref(),
            &collection,
            &filter_json,
            project_json.as_deref(),
            sort_json.as_deref(),
            sort_field.as_deref(),
            sort_asc,
            limit,
            skip,
        )
        .await
}

#[tauri::command]
pub async fn count_documents(
    conn_id: String,
    collection: String,
    filter_json: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<u64, AppError> {
    state
        .driver(&conn_id)?
        .count_documents_in(namespace.as_deref(), &collection, &filter_json)
        .await
}
