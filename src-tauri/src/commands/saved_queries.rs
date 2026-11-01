use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

use crate::error::AppError;

static SAVED_QUERIES_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SavedQuery {
    pub id: String,
    pub name: String,
    pub sql: String,
    pub created_at: String,
}

fn path() -> Result<PathBuf, AppError> {
    let dir = dirs::config_dir()
        .ok_or_else(|| AppError::new("Cannot determine config directory"))?
        .join("easydatabase");
    fs::create_dir_all(&dir).map_err(|e| AppError::new(e.to_string()))?;
    Ok(dir.join("saved_queries.json"))
}

fn load_all_from(p: &Path) -> Result<Vec<SavedQuery>, AppError> {
    if !p.exists() {
        return Ok(vec![]);
    }
    let raw = fs::read_to_string(p).map_err(|e| AppError::new(e.to_string()))?;
    serde_json::from_str(&raw).map_err(|e| AppError::new(e.to_string()))
}

fn save_all_to(p: &Path, queries: &[SavedQuery]) -> Result<(), AppError> {
    let json = serde_json::to_string_pretty(queries).map_err(|e| AppError::new(e.to_string()))?;
    crate::credentials::write_config(p, &json)
}

#[tauri::command]
pub async fn list_saved_queries() -> Result<Vec<SavedQuery>, AppError> {
    tokio::task::spawn_blocking(|| {
        let _guard = SAVED_QUERIES_LOCK
            .lock()
            .map_err(|_| AppError::new("Saved queries lock poisoned"))?;
        load_all_from(&path()?)
    })
    .await
    .map_err(|e| AppError::new(e.to_string()))?
}

#[tauri::command]
pub async fn create_saved_query(name: String, sql: String) -> Result<SavedQuery, AppError> {
    tokio::task::spawn_blocking(move || {
        let _guard = SAVED_QUERIES_LOCK
            .lock()
            .map_err(|_| AppError::new("Saved queries lock poisoned"))?;
        let p = path()?;
        let mut queries = load_all_from(&p)?;
        let q = SavedQuery {
            id: Uuid::new_v4().to_string(),
            name,
            sql,
            created_at: chrono::Utc::now().to_rfc3339(),
        };
        queries.push(q.clone());
        save_all_to(&p, &queries)?;
        Ok(q)
    })
    .await
    .map_err(|e| AppError::new(e.to_string()))?
}

#[tauri::command]
pub async fn delete_saved_query(id: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        let _guard = SAVED_QUERIES_LOCK
            .lock()
            .map_err(|_| AppError::new("Saved queries lock poisoned"))?;
        let p = path()?;
        let mut queries = load_all_from(&p)?;
        queries.retain(|q| q.id != id);
        save_all_to(&p, &queries)
    })
    .await
    .map_err(|e| AppError::new(e.to_string()))?
}

#[tauri::command]
pub async fn update_saved_query(
    id: String,
    name: String,
    sql: String,
) -> Result<SavedQuery, AppError> {
    tokio::task::spawn_blocking(move || {
        let _guard = SAVED_QUERIES_LOCK
            .lock()
            .map_err(|_| AppError::new("Saved queries lock poisoned"))?;
        let p = path()?;
        let mut queries = load_all_from(&p)?;
        let q = queries
            .iter_mut()
            .find(|q| q.id == id)
            .ok_or_else(|| AppError::new("Saved query not found"))?;
        q.name = name;
        q.sql = sql;
        let updated = q.clone();
        save_all_to(&p, &queries)?;
        Ok(updated)
    })
    .await
    .map_err(|e| AppError::new(e.to_string()))?
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn saved_queries_atomic_round_trip() {
        let dir = std::env::temp_dir().join(format!("ed-saved-q-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("saved_queries.json");

        assert!(load_all_from(&file).unwrap().is_empty());

        let q1 = SavedQuery {
            id: "q1".into(),
            name: "Active Users".into(),
            sql: "SELECT * FROM users WHERE active = true".into(),
            created_at: "2026-11-01T00:00:00Z".into(),
        };
        save_all_from_slice(&file, std::slice::from_ref(&q1));
        assert_eq!(load_all_from(&file).unwrap(), vec![q1]);

        fs::remove_dir_all(dir).unwrap();
    }

    fn save_all_from_slice(file: &Path, items: &[SavedQuery]) {
        save_all_to(file, items).unwrap();
    }
}
