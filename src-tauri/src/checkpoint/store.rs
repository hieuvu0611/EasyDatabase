use std::fs;
use std::path::{Path, PathBuf};

use super::CheckpointManifest;
use crate::error::AppError;

const MAX_ID_LEN: usize = 128;

/// On-disk layout: `<root>/<connection id>.json`, holding that connection's manifests.
pub struct CheckpointStore {
    root: PathBuf,
}

impl CheckpointStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// `<config dir>/easydatabase/checkpoints`, next to the app's other data files.
    pub fn default_root() -> Result<PathBuf, AppError> {
        Ok(dirs::config_dir()
            .ok_or_else(|| AppError::new("Cannot determine config directory"))?
            .join("easydatabase")
            .join("checkpoints"))
    }

    /// Manifests of `conn_id` (optionally one namespace), newest first.
    pub fn list(
        &self,
        conn_id: &str,
        namespace: Option<&str>,
    ) -> Result<Vec<CheckpointManifest>, AppError> {
        let mut manifests: Vec<CheckpointManifest> = self
            .read_all(conn_id)?
            .into_iter()
            .filter(|m| namespace.is_none_or(|ns| m.namespace == ns))
            .collect();
        manifests.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(manifests)
    }

    pub fn add(&self, manifest: CheckpointManifest) -> Result<CheckpointManifest, AppError> {
        let mut all = self.read_all(&manifest.connection_id)?;
        all.push(manifest.clone());
        self.write_all(&manifest.connection_id, &all)?;
        Ok(manifest)
    }

    pub fn update(
        &self,
        conn_id: &str,
        id: &str,
        name: String,
        note: String,
    ) -> Result<CheckpointManifest, AppError> {
        let mut updated = None;
        let all: Vec<CheckpointManifest> = self
            .read_all(conn_id)?
            .into_iter()
            .map(|m| {
                if m.id != id {
                    return m;
                }
                let next = CheckpointManifest {
                    name: name.clone(),
                    note: note.clone(),
                    ..m
                };
                updated = Some(next.clone());
                next
            })
            .collect();
        let updated = updated.ok_or_else(|| AppError::new("Checkpoint not found"))?;
        self.write_all(conn_id, &all)?;
        Ok(updated)
    }

    /// Remove the manifest and return it, so the caller can decide about its file.
    pub fn remove(&self, conn_id: &str, id: &str) -> Result<CheckpointManifest, AppError> {
        let (removed, kept): (Vec<_>, Vec<_>) = self
            .read_all(conn_id)?
            .into_iter()
            .partition(|m| m.id == id);
        let removed = removed
            .into_iter()
            .next()
            .ok_or_else(|| AppError::new("Checkpoint not found"))?;
        self.write_all(conn_id, &kept)?;
        Ok(removed)
    }

    fn read_all(&self, conn_id: &str) -> Result<Vec<CheckpointManifest>, AppError> {
        let path = self.connection_file(conn_id)?;
        let raw = match fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(io_err(e)),
        };
        serde_json::from_str(&raw)
            .map_err(|e| AppError::new(format!("Checkpoint list is corrupt: {e}")))
    }

    /// Write via temp file + rename so a crash never leaves half a file.
    fn write_all(&self, conn_id: &str, all: &[CheckpointManifest]) -> Result<(), AppError> {
        let path = self.connection_file(conn_id)?;
        fs::create_dir_all(&self.root).map_err(io_err)?;
        let json = serde_json::to_string_pretty(all).map_err(|e| AppError::new(e.to_string()))?;
        let tmp = path.with_extension("json.part");
        fs::write(&tmp, json).map_err(io_err)?;
        fs::rename(&tmp, &path).map_err(io_err)
    }

    fn connection_file(&self, conn_id: &str) -> Result<PathBuf, AppError> {
        validate_path_id(conn_id)?;
        Ok(self.root.join(format!("{conn_id}.json")))
    }
}

/// Connection ids become file names: allow only `[A-Za-z0-9_-]` so nothing escapes the root.
fn validate_path_id(id: &str) -> Result<(), AppError> {
    let is_valid = !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if is_valid {
        Ok(())
    } else {
        Err(AppError::new("Invalid connection id"))
    }
}

/// Delete a backup file; a file that is already gone is not an error.
pub fn remove_file_if_exists(path: &Path) -> Result<(), AppError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io_err(e)),
    }
}

fn io_err(e: std::io::Error) -> AppError {
    AppError::new(e.to_string())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    fn temp_store() -> (CheckpointStore, PathBuf) {
        let root = std::env::temp_dir().join(format!("ed-ckpt-{}", uuid::Uuid::new_v4()));
        (CheckpointStore::new(root.clone()), root)
    }

    fn manifest(id: &str, namespace: &str, created_at: &str) -> CheckpointManifest {
        CheckpointManifest {
            id: id.into(),
            connection_id: "conn-1".into(),
            engine: "postgres".into(),
            namespace: namespace.into(),
            name: format!("cp {id}"),
            note: String::new(),
            file_path: format!("/backups/{id}.sql"),
            created_at: created_at.into(),
            remote_key: None,
            remote_bucket: None,
            linked: false,
        }
    }

    #[test]
    fn lists_newest_first_filtered_by_namespace() {
        let (store, root) = temp_store();
        store
            .add(manifest("a", "public", "2026-01-01T00:00:00Z"))
            .unwrap();
        store
            .add(manifest("b", "public", "2026-02-01T00:00:00Z"))
            .unwrap();
        store
            .add(manifest("c", "other", "2026-03-01T00:00:00Z"))
            .unwrap();

        let ids: Vec<String> = store
            .list("conn-1", Some("public"))
            .unwrap()
            .into_iter()
            .map(|m| m.id)
            .collect();

        assert_eq!(ids, vec!["b", "a"]);
        assert_eq!(store.list("conn-1", None).unwrap().len(), 3);
        assert!(store.list("conn-2", None).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn updates_name_and_note_then_removes() {
        let (store, root) = temp_store();
        store
            .add(manifest("a", "public", "2026-01-01T00:00:00Z"))
            .unwrap();

        let updated = store
            .update("conn-1", "a", "v2".into(), "after migrate".into())
            .unwrap();
        assert_eq!(
            (updated.name.as_str(), updated.note.as_str()),
            ("v2", "after migrate")
        );
        assert_eq!(store.list("conn-1", None).unwrap()[0].name, "v2");

        let removed = store.remove("conn-1", "a").unwrap();
        assert_eq!(removed.file_path, "/backups/a.sql");
        assert!(store.list("conn-1", None).unwrap().is_empty());
        assert!(store.remove("conn-1", "a").is_err());
        assert!(store
            .update("conn-1", "a", "x".into(), String::new())
            .is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_manifests_written_before_remote_key_existed() {
        let (store, root) = temp_store();
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join("conn-1.json"),
            r#"[{"id":"a","connection_id":"conn-1","engine":"postgres","namespace":"public","name":"n","file_path":"/b/a.sql","created_at":"2026-01-01T00:00:00Z"}]"#,
        )
        .unwrap();
        assert_eq!(store.list("conn-1", None).unwrap()[0].remote_key, None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_connection_ids_that_escape_the_root() {
        let (store, _root) = temp_store();
        assert!(store.list("../etc", None).is_err());
        assert!(store.list("", None).is_err());
    }
}
