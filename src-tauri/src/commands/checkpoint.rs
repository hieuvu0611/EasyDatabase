//! Checkpoint commands: record, rename, list and forget backup versions. The backup and
//! restore themselves run through the regular `start_database_backup`/`_restore` jobs.

use std::path::Path;

use serde::Deserialize;
use tauri::State;

use crate::checkpoint::store::{remove_file_if_exists, CheckpointStore};
use crate::checkpoint::{CheckpointEntry, CheckpointManifest};
use crate::cloud;
use crate::commands::cloud_backup::configured;
use crate::error::AppError;
use crate::state::AppState;

const MAX_NAME_CHARS: usize = 100;
const MAX_NOTE_CHARS: usize = 1000;
const MAX_NAMESPACE_CHARS: usize = 255;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddCheckpointInput {
    pub conn_id: String,
    pub namespace: String,
    pub name: String,
    #[serde(default)]
    pub note: String,
    pub file_path: String,
    /// Set when the backup was uploaded to S3 (see `commands::cloud_backup`).
    #[serde(default)]
    pub remote_key: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkCheckpointInput {
    pub conn_id: String,
    pub namespace: String,
    pub name: String,
    #[serde(default)]
    pub note: String,
    /// An absolute local path, `s3://bucket/key`, or a bare key in the configured bucket.
    pub link: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckpointInput {
    pub conn_id: String,
    pub checkpoint_id: String,
    pub name: String,
    #[serde(default)]
    pub note: String,
}

#[tauri::command]
pub async fn list_checkpoints(
    conn_id: String,
    namespace: Option<String>,
) -> Result<Vec<CheckpointEntry>, AppError> {
    blocking(move || {
        Ok(store()?
            .list(&conn_id, namespace.as_deref())?
            .into_iter()
            .map(CheckpointEntry::from)
            .collect())
    })
    .await
}

/// Record a backup file as a named version: one just written by a backup job, or an
/// existing file linked by the user (a local file or an S3 object under the prefix).
#[tauri::command]
pub async fn add_checkpoint(
    input: AddCheckpointInput,
    state: State<'_, AppState>,
) -> Result<CheckpointEntry, AppError> {
    match &input.remote_key {
        Some(key) => cloud::ensure_under_prefix(&configured().await?.prefix, key)?,
        None => ensure_local_file(&input.file_path)?,
    }
    let manifest = CheckpointManifest {
        id: uuid::Uuid::new_v4().to_string(),
        engine: state.db_type(&input.conn_id)?,
        namespace: validate_namespace(&input.namespace)?,
        name: validate_name(&input.name)?,
        note: validate_note(&input.note)?,
        file_path: validate_file_path(&input.file_path)?,
        created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        remote_key: input.remote_key,
        remote_bucket: None,
        linked: false,
        connection_id: input.conn_id,
    };
    blocking(move || store()?.add(manifest).map(CheckpointEntry::from)).await
}

/// Record a user-typed link (someone else's backup) as a version without checking it
/// is reachable: a bad link surfaces as a normal restore error.
#[tauri::command]
pub async fn link_checkpoint(
    input: LinkCheckpointInput,
    state: State<'_, AppState>,
) -> Result<CheckpointEntry, AppError> {
    let target = resolve_link(&input.link)?;
    let manifest = CheckpointManifest {
        id: uuid::Uuid::new_v4().to_string(),
        engine: state.db_type(&input.conn_id)?,
        namespace: validate_namespace(&input.namespace)?,
        name: validate_name(&input.name)?,
        note: validate_note(&input.note)?,
        file_path: target.file_path,
        created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        remote_key: target.remote.as_ref().map(|l| l.key.clone()),
        remote_bucket: target.remote.and_then(|l| l.bucket),
        linked: true,
        connection_id: input.conn_id,
    };
    blocking(move || store()?.add(manifest).map(CheckpointEntry::from)).await
}

struct LinkTarget {
    file_path: String,
    remote: Option<cloud::S3Link>,
}

/// Local paths are kept as typed; S3 links get a staging path like uploaded versions.
fn resolve_link(link: &str) -> Result<LinkTarget, AppError> {
    let trimmed = link.trim();
    if Path::new(trimmed).is_absolute() && !trimmed.starts_with("s3://") {
        return Ok(LinkTarget {
            file_path: validate_file_path(trimmed)?,
            remote: None,
        });
    }
    if !trimmed.starts_with("s3://") {
        return Err(AppError::new(
            "Link must be an absolute file path or an s3://bucket/key URL",
        ));
    }
    let remote = cloud::parse_s3_link(trimmed)?;
    let file_name = remote.key.rsplit('/').next().unwrap_or("backup");
    let file_path = cloud::staging_path(&cloud::staging_root()?, file_name)?
        .to_string_lossy()
        .into_owned();
    Ok(LinkTarget {
        file_path,
        remote: Some(remote),
    })
}

#[tauri::command]
pub async fn update_checkpoint(input: UpdateCheckpointInput) -> Result<CheckpointEntry, AppError> {
    let name = validate_name(&input.name)?;
    let note = validate_note(&input.note)?;
    blocking(move || {
        store()?
            .update(&input.conn_id, &input.checkpoint_id, name, note)
            .map(CheckpointEntry::from)
    })
    .await
}

/// Forget a version; with `delete_file`, also delete the backup file it points to.
/// Linked versions point at someone else's file, which is never deleted.
#[tauri::command]
pub async fn delete_checkpoint(
    conn_id: String,
    checkpoint_id: String,
    delete_file: bool,
) -> Result<(), AppError> {
    blocking(move || {
        let removed = store()?.remove(&conn_id, &checkpoint_id)?;
        if delete_file && !removed.linked {
            remove_file_if_exists(Path::new(&removed.file_path))?;
        }
        Ok(())
    })
    .await
}

fn store() -> Result<CheckpointStore, AppError> {
    Ok(CheckpointStore::new(CheckpointStore::default_root()?))
}

/// Run store file I/O off the async runtime threads.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::new(format!("checkpoint store task failed: {e}")))?
}

fn validate_name(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim();
    let count = trimmed.chars().count();
    if count == 0 || count > MAX_NAME_CHARS {
        return Err(AppError::new(format!(
            "Checkpoint name must be 1–{MAX_NAME_CHARS} characters"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_note(note: &str) -> Result<String, AppError> {
    let trimmed = note.trim();
    if trimmed.chars().count() > MAX_NOTE_CHARS {
        return Err(AppError::new(format!(
            "Checkpoint note must be at most {MAX_NOTE_CHARS} characters"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_namespace(namespace: &str) -> Result<String, AppError> {
    let is_valid = !namespace.is_empty()
        && namespace != "*"
        && namespace.chars().count() <= MAX_NAMESPACE_CHARS;
    if is_valid {
        Ok(namespace.to_string())
    } else {
        Err(AppError::new("A checkpoint needs one schema or database"))
    }
}

fn validate_file_path(file_path: &str) -> Result<String, AppError> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() || !Path::new(trimmed).is_absolute() {
        return Err(AppError::new("Backup file path must be an absolute path"));
    }
    Ok(trimmed.to_string())
}

/// A local version must point at a backup file that is actually there.
fn ensure_local_file(file_path: &str) -> Result<(), AppError> {
    if Path::new(file_path.trim()).is_file() {
        Ok(())
    } else {
        Err(AppError::new("Backup file does not exist"))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn validates_names_notes_namespaces_and_paths() {
        assert_eq!(validate_name("  trước migrate  ").unwrap(), "trước migrate");
        assert!(validate_name("   ").is_err());
        assert!(validate_name(&"x".repeat(MAX_NAME_CHARS + 1)).is_err());
        assert_eq!(validate_note("  ").unwrap(), "");
        assert!(validate_note(&"x".repeat(MAX_NOTE_CHARS + 1)).is_err());
        assert!(validate_namespace("public").is_ok());
        assert!(validate_namespace("").is_err());
        assert!(validate_namespace("*").is_err());
        assert!(validate_file_path("relative/backup.sql").is_err());
        assert!(validate_file_path("").is_err());
        #[cfg(unix)]
        assert!(validate_file_path("/tmp/backup.sql").is_ok());
    }

    #[test]
    fn resolves_local_and_s3_links() {
        #[cfg(unix)]
        {
            let local = resolve_link(" /shared/friend/public_v1.sql ").unwrap();
            assert_eq!(local.file_path, "/shared/friend/public_v1.sql");
            assert!(local.remote.is_none());
        }
        let remote = resolve_link("s3://team/backups/v1.sql").unwrap();
        let link = remote.remote.unwrap();
        assert_eq!(link.bucket.as_deref(), Some("team"));
        assert_eq!(link.key, "backups/v1.sql");
        assert!(remote.file_path.ends_with("_v1.sql"));
        assert!(resolve_link("relative/v1.sql").is_err());
        assert!(resolve_link("https://example.com/v1.sql").is_err());
        assert!(resolve_link("s3://team/").is_err());
    }

    #[test]
    fn local_versions_require_an_existing_file() {
        let dir = std::env::temp_dir().join(format!("ed-ckpt-link-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("v1.sql");
        std::fs::write(&file, "SELECT 1;").unwrap();
        assert!(ensure_local_file(file.to_str().unwrap()).is_ok());
        assert!(ensure_local_file(dir.join("missing.sql").to_str().unwrap()).is_err());
        assert!(ensure_local_file(dir.to_str().unwrap()).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
