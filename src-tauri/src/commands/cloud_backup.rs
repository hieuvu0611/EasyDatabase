//! S3 transport for backups: move a local backup file to/from the configured bucket.
//! Producing and restoring the file itself stays with `start_database_backup`/`_restore`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use tauri::Emitter;

use crate::checkpoint::store::remove_file_if_exists;
use crate::cloud::{self, s3};
use crate::commands::backup_import::BackupStatusPayload;
use crate::commands::settings::{load_settings_internal, S3Config};
use crate::error::AppError;
use crate::state::AppState;
use tauri::State;

/// Listing/testing is a single round trip; don't let a dead endpoint hang the UI.
const LIST_TIMEOUT: Duration = Duration::from_secs(20);

pub(crate) async fn configured() -> Result<S3Config, AppError> {
    load_settings_internal()
        .await?
        .backup
        .s3
        .ok_or_else(|| AppError::new("S3 is not configured"))
}

#[tauri::command]
pub fn save_s3_secret(secret: String) -> Result<(), AppError> {
    if secret.trim().is_empty() {
        return Err(AppError::new("S3 secret key must not be empty"));
    }
    s3::write_secret(secret.trim())
}

#[tauri::command]
pub fn has_s3_secret() -> bool {
    s3::read_secret().is_ok()
}

/// Lists the bucket prefix: proves endpoint, credentials and bucket are right.
#[tauri::command]
pub async fn test_s3_connection() -> Result<(), AppError> {
    let cfg = configured().await?;
    list_with_timeout(&cfg, cloud::normalized_prefix(&cfg.prefix))
        .await
        .map(|_| ())
}

#[tauri::command]
pub async fn list_s3_backups(namespace: String) -> Result<Vec<s3::RemoteObject>, AppError> {
    let cfg = configured().await?;
    let key = cloud::object_key(&cfg.prefix, &namespace, "x")?;
    let prefix = key.strip_suffix("/x").unwrap_or(&key);
    list_with_timeout(&cfg, prefix).await
}

async fn list_with_timeout(
    cfg: &S3Config,
    prefix: &str,
) -> Result<Vec<s3::RemoteObject>, AppError> {
    let store = s3::build_store(cfg).await?;
    tokio::time::timeout(LIST_TIMEOUT, s3::list(store.as_ref(), prefix))
        .await
        .map_err(|_| AppError::new("S3: request timed out"))?
}

/// A staging path the backup job should write to before `start_s3_upload`.
#[tauri::command]
pub fn new_s3_staging_path(file_name: String) -> Result<String, AppError> {
    let root = cloud::staging_root()?;
    std::fs::create_dir_all(&root).map_err(|e| AppError::new(e.to_string()))?;
    Ok(cloud::staging_path(&root, &file_name)?
        .to_string_lossy()
        .into_owned())
}

/// Upload a finished staging file as `<prefix>/<namespace>/<file_name>`, then delete it.
/// Returns `(job id, object key)`.
#[tauri::command]
pub async fn start_s3_upload(
    staging_path: String,
    namespace: String,
    file_name: String,
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(String, String), AppError> {
    let local = PathBuf::from(&staging_path);
    cloud::ensure_in_staging(&cloud::staging_root()?, &local)?;
    let cfg = configured().await?;
    let key = cloud::object_key(&cfg.prefix, &namespace, &file_name)?;
    let store = s3::build_store(&cfg).await?;
    let job_id = uuid::Uuid::new_v4().to_string();
    let cancellation = state.register_transfer(&job_id);
    let state = state.inner().clone();
    let (id, object_key) = (job_id.clone(), key.clone());
    tauri::async_runtime::spawn(async move {
        emit(&app_handle, &id, "upload", "running", 0, None);
        let result = s3::upload_file(
            store.as_ref(),
            &local,
            &object_key,
            progress_emitter(&app_handle, &id, "upload"),
            &cancellation,
        )
        .await;
        let result = match tokio::fs::remove_file(&local).await {
            Ok(()) => result,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => result,
            Err(error) => {
                let previous = match result {
                    Ok(true) => "Upload completed".to_owned(),
                    Ok(false) => "Upload cancelled".to_owned(),
                    Err(error) => error.to_string(),
                };
                Err(AppError::new(format!(
                    "{previous}; failed to remove staging file: {error}"
                )))
            }
        };
        state.finish_transfer(&id);
        finish(&app_handle, &id, "upload", result);
    });
    Ok((job_id, key))
}

/// Download `key` (from `bucket`, default the configured one) to a new staging file.
/// Returns `(job id, staging path)`. Read-only, so linked keys outside the prefix are
/// allowed; the staging file name is still sanitised.
#[tauri::command]
pub async fn start_s3_download(
    key: String,
    bucket: Option<String>,
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(String, String), AppError> {
    let mut cfg = configured().await?;
    cloud::validate_object_key(&key)?;
    if let Some(bucket) = bucket.filter(|b| !b.trim().is_empty()) {
        cfg = S3Config { bucket, ..cfg };
    }
    let file_name = key.rsplit('/').next().unwrap_or_default();
    let root = cloud::staging_root()?;
    std::fs::create_dir_all(&root).map_err(|e| AppError::new(e.to_string()))?;
    let local = cloud::staging_path(&root, file_name)?;
    let store = s3::build_store(&cfg).await?;
    let job_id = uuid::Uuid::new_v4().to_string();
    let cancellation = state.register_transfer(&job_id);
    let state = state.inner().clone();
    let (id, dst) = (job_id.clone(), local.clone());
    tauri::async_runtime::spawn(async move {
        emit(&app_handle, &id, "download", "running", 0, None);
        let result = s3::download_file(
            store.as_ref(),
            &key,
            &dst,
            progress_emitter(&app_handle, &id, "download"),
            &cancellation,
        )
        .await;
        state.finish_transfer(&id);
        finish(&app_handle, &id, "download", result);
    });
    Ok((job_id, local.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn delete_s3_backup(key: String) -> Result<(), AppError> {
    let cfg = configured().await?;
    cloud::ensure_under_prefix(&cfg.prefix, &key)?;
    s3::delete(s3::build_store(&cfg).await?.as_ref(), &key).await
}

/// Remove a staging file after restore; refuses anything outside the staging dir.
#[tauri::command]
pub fn discard_staging_file(path: String) -> Result<(), AppError> {
    let path = Path::new(&path);
    cloud::ensure_in_staging(&cloud::staging_root()?, path)?;
    remove_file_if_exists(path)
}

/// Emit progress only when the percentage changes, not on every received chunk.
fn progress_emitter<'a>(
    app: &'a tauri::AppHandle,
    id: &'a str,
    job_type: &'a str,
) -> impl Fn(u32) + 'a {
    let last = AtomicU32::new(0);
    move |p| {
        if last.swap(p, Ordering::Relaxed) != p {
            emit(app, id, job_type, "running", p, None);
        }
    }
}

#[tauri::command]
pub fn cancel_s3_transfer(job_id: String, state: State<'_, AppState>) -> Result<(), AppError> {
    if state.cancel_transfer(&job_id) {
        Ok(())
    } else {
        Err(AppError::new("Transfer has finished or is being finalized"))
    }
}

fn finish(app: &tauri::AppHandle, id: &str, job_type: &str, result: Result<bool, AppError>) {
    match result {
        Ok(true) => emit(app, id, job_type, "completed", 100, None),
        Ok(false) => emit(app, id, job_type, "cancelled", 0, None),
        Err(e) => emit(app, id, job_type, "failed", 0, Some(e.0)),
    }
}

fn emit(
    app: &tauri::AppHandle,
    id: &str,
    job_type: &str,
    status: &str,
    progress: u32,
    error: Option<String>,
) {
    // Same as the backup job: a closed window just means nobody is listening.
    let _ = app.emit(
        "backup-status",
        BackupStatusPayload {
            id: id.to_string(),
            job_type: job_type.to_string(),
            status: status.to_string(),
            progress: Some(progress),
            current: None,
            total: None,
            rows: None,
            table: None,
            error,
        },
    );
}
