//! Checkpoints: a per-connection list of named backup versions. The backup file itself
//! is a plain logical backup written by the regular backup job to a user-chosen path;
//! this module only records which file holds which version.

pub mod store;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CheckpointManifest {
    pub id: String,
    pub connection_id: String,
    pub engine: String,
    /// Schema (Postgres) or database (MySQL/MongoDB) the backup covers.
    pub namespace: String,
    pub name: String,
    #[serde(default)]
    pub note: String,
    /// Absolute path of the backup file.
    pub file_path: String,
    /// RFC 3339 UTC; string order is time order.
    pub created_at: String,
    /// S3 object key when this version was stored remotely; `file_path` is then only
    /// the (already deleted) staging file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_key: Option<String>,
    /// Bucket of `remote_key` when it is not the configured one (a linked `s3://` URL).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_bucket: Option<String>,
    /// Recorded from a user-typed link rather than produced by our own backup job, so
    /// the file belongs to someone else and must never be deleted along with the version.
    #[serde(default)]
    pub linked: bool,
}

/// A manifest as shown in the UI, with whether its backup file is still on disk.
#[derive(Debug, Clone, Serialize)]
pub struct CheckpointEntry {
    #[serde(flatten)]
    pub manifest: CheckpointManifest,
    pub file_exists: bool,
}

impl From<CheckpointManifest> for CheckpointEntry {
    fn from(manifest: CheckpointManifest) -> Self {
        let file_exists = std::path::Path::new(&manifest.file_path).is_file();
        Self {
            manifest,
            file_exists,
        }
    }
}
