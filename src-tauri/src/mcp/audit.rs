//! Privacy-preserving audit log for MCP write attempts.
//! Entries contain only a request ID, tool name, outcome and timestamp; arguments,
//! SQL, database identifiers and returned errors are deliberately excluded.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

use crate::error::AppError;

#[derive(Serialize, Deserialize, Clone)]
pub struct AuditEntry {
    pub timestamp: String,
    pub conn_id: String,
    pub sql: String,
}

fn audit_path() -> Result<PathBuf, AppError> {
    #[cfg(test)]
    if let Some(dir) = std::env::var_os("TOOLSQL_TEST_CONFIG_DIR") {
        let dir = PathBuf::from(dir);
        fs::create_dir_all(&dir).map_err(|e| AppError::new(e.to_string()))?;
        return Ok(dir.join("audit.jsonl"));
    }
    let dir = dirs::config_dir()
        .ok_or_else(|| AppError::new("Cannot determine config directory"))?
        .join("easydatabase");
    fs::create_dir_all(&dir).map_err(|e| AppError::new(e.to_string()))?;
    Ok(dir.join("audit.jsonl"))
}

pub async fn append(request_id: &str, tool: &str, outcome: &str) -> Result<(), AppError> {
    let entry = audit_entry(request_id, tool, outcome);
    tokio::task::spawn_blocking(move || append_to_path(&audit_path()?, &entry))
        .await
        .map_err(|e| AppError::new(e.to_string()))?
}

fn audit_entry(request_id: &str, tool: &str, outcome: &str) -> AuditEntry {
    AuditEntry {
        timestamp: now_rfc3339(),
        conn_id: String::new(),
        sql: format!("MCP {tool} {outcome} [{request_id}]"),
    }
}

fn append_to_path(path: &std::path::Path, entry: &AuditEntry) -> Result<(), AppError> {
    // Serialize writes to avoid interleaving records from concurrent requests.
    static AUDIT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = AUDIT_LOCK
        .lock()
        .map_err(|e| AppError::new(e.to_string()))?;
    let line = serde_json::to_string(entry).map_err(|e| AppError::new(e.to_string()))?;
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|e| AppError::new(e.to_string()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|e| AppError::new(e.to_string()))?;
    }
    writeln!(file, "{line}").map_err(|e| AppError::new(e.to_string()))?;
    file.sync_data().map_err(|e| AppError::new(e.to_string()))
}

/// Read the most-recent `limit` entries (newest first).
pub async fn read_recent(limit: usize) -> Result<Vec<AuditEntry>, AppError> {
    let path = audit_path()?;
    if !path.exists() {
        return Ok(vec![]);
    }
    tokio::task::spawn_blocking(move || read_recent_from_path(&path, limit))
        .await
        .map_err(|e| AppError::new(e.to_string()))?
}

fn sanitize_entry(mut entry: AuditEntry) -> AuditEntry {
    if !entry.sql.starts_with("MCP ") {
        entry.conn_id.clear();
        entry.sql = "[redacted legacy entry]".to_string();
    } else if !entry.conn_id.is_empty() {
        entry.conn_id.clear();
    }
    entry
}

fn read_recent_from_path(
    path: &std::path::Path,
    limit: usize,
) -> Result<Vec<AuditEntry>, AppError> {
    if limit == 0 || !path.exists() {
        return Ok(vec![]);
    }
    use std::io::{Read, Seek, SeekFrom};
    let mut file = fs::File::open(path).map_err(|e| AppError::new(e.to_string()))?;
    let file_len = file
        .metadata()
        .map_err(|e| AppError::new(e.to_string()))?
        .len();
    if file_len == 0 {
        return Ok(vec![]);
    }
    let mut window = ((limit as u64).saturating_mul(512))
        .max(64 * 1024)
        .min(file_len);
    loop {
        let drop_first_partial = if file_len > window {
            file.seek(SeekFrom::End(-(window as i64)))
                .map_err(|e| AppError::new(e.to_string()))?;
            true
        } else {
            file.seek(SeekFrom::Start(0))
                .map_err(|e| AppError::new(e.to_string()))?;
            false
        };
        let mut buf = Vec::new();
        file.read_to_end(&mut buf)
            .map_err(|e| AppError::new(e.to_string()))?;
        let text = String::from_utf8_lossy(&buf);
        let mut lines = text.lines();
        if drop_first_partial {
            let _ = lines.next();
        }
        let all: Vec<AuditEntry> = lines
            .filter(|l| !l.trim().is_empty())
            .filter_map(|l| serde_json::from_str::<AuditEntry>(l).ok())
            .map(sanitize_entry)
            .collect();
        if all.len() >= limit || window >= file_len {
            let start = all.len().saturating_sub(limit);
            // Reverse the slice so newest (last-written) entries come first
            return Ok(all[start..].iter().rev().cloned().collect());
        }
        window = window.saturating_mul(2).min(file_len);
    }
}

/// Return all entries as a RFC 4180-compliant CSV string.
pub fn export_csv() -> Result<String, AppError> {
    export_csv_from_path(&audit_path()?)
}

fn export_csv_from_path(path: &std::path::Path) -> Result<String, AppError> {
    if !path.exists() {
        return Ok("timestamp,conn_id,sql\n".into());
    }
    let content = fs::read_to_string(path).map_err(|e| AppError::new(e.to_string()))?;
    let mut out = "\"timestamp\",\"conn_id\",\"sql\"\n".to_string();
    for line in content.lines().filter(|l| !l.trim().is_empty()) {
        if let Ok(raw) = serde_json::from_str::<AuditEntry>(line) {
            let e = sanitize_entry(raw);
            out.push_str(&csv_field(&e.timestamp));
            out.push(',');
            out.push_str(&csv_field(&e.conn_id));
            out.push(',');
            out.push_str(&csv_field(&e.sql));
            out.push('\n');
        }
    }
    Ok(out)
}

/// Quote a CSV field per RFC 4180: wrap in double-quotes, escape internal double-quotes,
/// and replace embedded newlines with a space (preserves column count).
fn csv_field(s: &str) -> String {
    let inner = s.replace('"', "\"\"").replace('\n', " ").replace('\r', "");
    format!("\"{inner}\"")
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn audit_writes_separate_json_records_and_reports_errors() {
        let dir = std::env::temp_dir().join(format!("easydatabase-audit-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("audit.jsonl");
        let entry = audit_entry("test-id", "delete_row", "requested");
        append_to_path(&path, &entry).unwrap();
        append_to_path(&path, &entry).unwrap();
        let content = fs::read_to_string(&path).unwrap();
        assert_eq!(content.lines().count(), 2);
        for line in content.lines() {
            let parsed: AuditEntry = serde_json::from_str(line).unwrap();
            assert_eq!(parsed.sql, entry.sql);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert!(append_to_path(&dir, &entry).is_err());
        let recent = read_recent_from_path(&path, 1).unwrap();
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].sql, entry.sql);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn read_recent_expands_seek_window_for_large_audit_files() {
        let dir =
            std::env::temp_dir().join(format!("easydatabase-audit-seek-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("audit.jsonl");
        let padding = "x".repeat(20_000);
        for i in 0..8 {
            let entry = AuditEntry {
                timestamp: format!("2026-11-01T00:00:0{i}Z"),
                conn_id: String::new(),
                sql: format!("MCP run_query succeeded [id-{i}-{padding}]"),
            };
            append_to_path(&path, &entry).unwrap();
        }
        assert!(fs::metadata(&path).unwrap().len() > 128 * 1024);
        let recent = read_recent_from_path(&path, 5).unwrap();
        assert_eq!(recent.len(), 5);
        assert_eq!(recent[0].timestamp, "2026-11-01T00:00:07Z");
        assert_eq!(recent[4].timestamp, "2026-11-01T00:00:03Z");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn legacy_sql_entries_are_redacted_on_read_and_csv_export() {
        let dir = std::env::temp_dir().join(format!(
            "easydatabase-audit-redact-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("audit.jsonl");
        let legacy = AuditEntry {
            timestamp: "2026-10-01T00:00:00Z".into(),
            conn_id: "prod-db".into(),
            sql: "SELECT * FROM users WHERE secret = 'top-secret'".into(),
        };
        let modern = audit_entry("req-1", "update_row", "succeeded");
        append_to_path(&path, &legacy).unwrap();
        append_to_path(&path, &modern).unwrap();

        let recent = read_recent_from_path(&path, 10).unwrap();
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].sql, modern.sql);
        assert_eq!(recent[1].conn_id, "");
        assert_eq!(recent[1].sql, "[redacted legacy entry]");

        let csv = export_csv_from_path(&path).unwrap();
        assert!(!csv.contains("top-secret"));
        assert!(!csv.contains("prod-db"));
        assert!(csv.contains("[redacted legacy entry]"));
        fs::remove_dir_all(dir).unwrap();
    }
}
