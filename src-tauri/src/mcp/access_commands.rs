use tauri::State;

use crate::{error::AppError, state::AppState};

#[tauri::command]
pub(crate) async fn get_mcp_connection_read_only(
    conn_id: String,
    state: State<'_, AppState>,
) -> Result<Option<bool>, AppError> {
    state.connection_read_only(&conn_id)
}
