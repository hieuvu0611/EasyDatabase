use crate::{
    error::AppError,
    model::{DeleteRowInput, InsertRowInput, QueryResult, UpdateRowInput},
    state::AppState,
};
use tauri::State;

#[tauri::command]
pub async fn insert_row(
    conn_id: String,
    input: InsertRowInput,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Inserting rows is blocked.",
        ));
    }
    state.driver(&conn_id)?.insert_row(input).await
}

#[tauri::command]
pub async fn update_row(
    conn_id: String,
    input: UpdateRowInput,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Updating rows is blocked.",
        ));
    }
    state.driver(&conn_id)?.update_row(input).await
}

#[tauri::command]
pub async fn delete_row(
    conn_id: String,
    input: DeleteRowInput,
    state: State<'_, AppState>,
) -> Result<QueryResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Deleting rows is blocked.",
        ));
    }
    state.driver(&conn_id)?.delete_row(input).await
}
