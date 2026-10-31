use crate::{
    error::AppError,
    model::{
        BatchEditInput, DeleteDocumentInput, InsertDocumentInput, QueryResult,
        ReplaceDocumentInput, UpdateDocumentInput,
    },
    state::AppState,
};
use tauri::{Emitter, State};

#[derive(Clone, serde::Serialize)]
struct QueryCancellationError {
    request_id: String,
    message: String,
}

#[derive(Clone, serde::Serialize)]
struct QueryCancellationReady {
    request_id: String,
    cooperative: bool,
}

#[tauri::command]
pub async fn run_console_query(
    conn_id: String,
    sql: String,
    namespace: Option<String>,
    request_id: String,
    read_only: bool,
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if read_only || state.is_read_only(&conn_id) {
        let engine = state.db_type(&conn_id)?;
        if !crate::drivers::is_read_only_query(&engine, &sql) {
            return Err(AppError::new(if read_only {
                "Statement is not read-only. Use the write tool for INSERT/UPDATE/DELETE/DDL."
            } else {
                "Database connection is in Read-Only mode. Modify/Delete operations are blocked."
            }));
        }
    }
    let driver = state.driver(&conn_id)?;
    if !driver.supports_query_cancellation(&sql, read_only) {
        return run_console_without_cancellation(
            driver.as_ref(),
            namespace.as_deref(),
            &sql,
            read_only,
        )
        .await;
    }
    let (registration, cancel, sender) = state.query_cancellations.register(&request_id)?;
    window
        .emit(
            "console-query-ready",
            QueryCancellationReady {
                request_id: request_id.clone(),
                cooperative: driver.query_cancellation_is_cooperative(),
            },
        )
        .map_err(|error| {
            AppError::new(format!("Failed to register query cancellation: {error}"))
        })?;
    let report_error = std::sync::Arc::new(move |message| {
        if let Err(error) = window.emit(
            "console-query-cancel-error",
            QueryCancellationError {
                request_id: request_id.clone(),
                message,
            },
        ) {
            eprintln!("Failed to report query cancellation error: {error}");
        }
    });
    crate::query_cancellation::run_managed(registration, sender, async move {
        driver
            .run_cancellable_query_in(namespace.as_deref(), &sql, read_only, cancel, report_error)
            .await
    })
    .await
}

pub(crate) async fn run_console_without_cancellation(
    driver: &dyn crate::drivers::Driver,
    namespace: Option<&str>,
    sql: &str,
    read_only: bool,
) -> Result<QueryResult, AppError> {
    if read_only {
        driver.run_read_only_query_in(namespace, sql).await
    } else {
        driver.run_query_in(namespace, sql).await
    }
}

#[tauri::command]
pub fn cancel_console_query(
    request_id: String,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if state.query_cancellations.cancel(&request_id) {
        Ok(())
    } else {
        Err(AppError::new("Query is no longer running"))
    }
}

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
            "Analyze Plan supports read-only statements only.",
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
