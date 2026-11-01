use std::time::Instant;

use tauri::State;

use crate::agent_actions::change_set::{
    self, ChangeSetApplyResult, ChangeSetPreview, RowChangeRequest, StoredChangeSet,
};
use crate::error::AppError;
use crate::state::AppState;

const READ_ONLY_MESSAGE: &str = "Database connection is in Read-Only mode. Row edits are blocked.";

/// Reads the current rows for a requested change and returns a diff plus a single-use token.
#[tauri::command]
pub async fn preview_row_changes(
    conn_id: String,
    input: RowChangeRequest,
    state: State<'_, AppState>,
) -> Result<ChangeSetPreview, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(READ_ONLY_MESSAGE));
    }
    let driver = state.driver(&conn_id)?;
    let effective_namespace = input
        .namespace
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| driver.current_namespace());
    let mut normalized_input = input.clone();
    normalized_input.namespace = effective_namespace.clone();
    let diff = change_set::preview(driver.as_ref(), &normalized_input).await?;
    let token = uuid::Uuid::new_v4().to_string();
    if !diff.rows.is_empty() {
        state.store_change_set(
            token.clone(),
            StoredChangeSet {
                conn_id,
                table: input.table.clone(),
                namespace: effective_namespace,
                pk_column: input.pk_column.clone(),
                rows: diff.rows.clone(),
                created: Instant::now(),
            },
        );
    }
    Ok(ChangeSetPreview {
        token,
        table: input.table,
        pk_column: input.pk_column,
        rows: diff.rows,
        unchanged_pks: diff.unchanged_pks,
        missing_pks: diff.missing_pks,
    })
}

/// Applies a previewed change set. The token is consumed even when apply fails.
#[tauri::command]
pub async fn apply_row_changes(
    conn_id: String,
    token: String,
    state: State<'_, AppState>,
) -> Result<ChangeSetApplyResult, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(READ_ONLY_MESSAGE));
    }
    let stored = state.take_change_set(&token).ok_or_else(|| {
        AppError::new(
            "This change set is unknown, expired or was already applied. Preview it again.",
        )
    })?;
    if stored.conn_id != conn_id {
        return Err(AppError::new(
            "This change set was previewed on a different connection and was discarded.",
        ));
    }
    let driver = state.driver(&conn_id)?;
    change_set::apply(driver.as_ref(), &stored).await
}
