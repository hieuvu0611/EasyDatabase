use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::error::AppError;
use crate::export::job::{run_export, ExportProgress, ExportRequest, ExportSummary, CANCELLED};
use crate::export::ExportOptions;
use crate::state::AppState;

/// Shared with backup/restore so the frontend job store handles every job kind.
const STATUS_EVENT: &str = "backup-status";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartExportInput {
    /// Minted by the frontend (UUID) so it can track the job before any event fires.
    pub job_id: String,
    pub conn_id: String,
    /// Schema (Postgres) or database (MySQL/MongoDB) holding the tables.
    pub namespace: Option<String>,
    pub tables: Vec<String>,
    pub output_path: String,
    pub options: ExportOptions,
}

#[derive(Clone, Serialize)]
struct ExportStatusPayload {
    id: String,
    job_type: &'static str,
    status: &'static str, // "running" | "completed" | "failed" | "cancelled"
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    current: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rows: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    table: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dropped_fields: Option<u64>,
    error: Option<String>,
}

impl ExportStatusPayload {
    fn new(id: &str, status: &'static str) -> Self {
        Self {
            id: id.to_string(),
            job_type: "export",
            status,
            progress: None,
            current: None,
            total: None,
            rows: None,
            table: None,
            dropped_fields: None,
            error: None,
        }
    }

    fn running(id: &str, p: &ExportProgress) -> Self {
        let percent = (p.table_index * 100)
            .checked_div(p.table_count)
            .and_then(|v| u32::try_from(v).ok());
        Self {
            progress: percent,
            current: Some(p.table_index),
            total: Some(p.table_count),
            rows: Some(p.rows),
            table: Some(p.table.clone()),
            ..Self::new(id, "running")
        }
    }

    fn finished(id: &str, result: &Result<ExportSummary, AppError>) -> Self {
        match result {
            Ok(summary) => Self {
                progress: Some(100),
                current: Some(summary.tables),
                total: Some(summary.tables),
                rows: Some(summary.rows),
                dropped_fields: Some(summary.dropped_fields).filter(|n| *n > 0),
                ..Self::new(id, "completed")
            },
            Err(e) if e.0 == CANCELLED => Self::new(id, "cancelled"),
            Err(e) => Self {
                error: Some(e.0.clone()),
                ..Self::new(id, "failed")
            },
        }
    }
}

/// Start a background export of one or more tables under `input.job_id`; progress
/// arrives on the `backup-status` event with `job_type: "export"`.
#[tauri::command]
pub fn start_table_export(
    input: StartExportInput,
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, AppError> {
    input.options.validate()?;
    let job_id = uuid::Uuid::parse_str(&input.job_id)
        .map_err(|_| AppError::new("Invalid export job id"))?
        .to_string();
    let driver = state.driver(&input.conn_id)?;
    let cancel = state
        .register_export(&job_id)
        .ok_or_else(|| AppError::new("An export with this id is already running"))?;
    let state = state.inner().clone();

    let request = ExportRequest {
        namespace: input.namespace,
        tables: input.tables,
        options: input.options,
        output_path: PathBuf::from(input.output_path),
    };
    let id = job_id.clone();
    tauri::async_runtime::spawn(async move {
        let progress_handle = app_handle.clone();
        let progress_id = id.clone();
        let on_progress = Arc::new(move |p: ExportProgress| {
            emit(
                &progress_handle,
                ExportStatusPayload::running(&progress_id, &p),
            );
        });
        let result = run_export(driver, request, cancel, on_progress).await;
        state.finish_export(&id);
        emit(&app_handle, ExportStatusPayload::finished(&id, &result));
    });
    Ok(job_id)
}

#[tauri::command]
pub fn cancel_export(job_id: String, state: State<'_, AppState>) -> Result<(), AppError> {
    if state.cancel_export(&job_id) {
        Ok(())
    } else {
        Err(AppError::new("Export job not found or already finished"))
    }
}

fn emit(app_handle: &AppHandle, payload: ExportStatusPayload) {
    // Only fails when the webview is gone; there is nobody left to notify.
    if let Err(e) = app_handle.emit(STATUS_EVENT, payload) {
        eprintln!("[export] failed to emit status: {e}");
    }
}
