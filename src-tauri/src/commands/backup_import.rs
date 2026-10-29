use crate::{error::AppError, state::AppState};
use std::collections::HashMap;
use std::fs;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;

#[tauri::command]
pub async fn import_csv_data(
    conn_id: String,
    table: String,
    file_path: String,
    mapping: HashMap<String, String>, // Target DB Column -> Source CSV Header Name
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Import operations are blocked.",
        ));
    }
    let file = fs::File::open(&file_path).map_err(|e| AppError::new(e.to_string()))?;
    let mut rdr = csv::ReaderBuilder::new().from_reader(file);

    // Read headers to map names to indices
    let headers = rdr
        .headers()
        .map_err(|e| AppError::new(e.to_string()))?
        .clone();
    let header_map: HashMap<String, usize> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| (h.to_string(), i))
        .collect();

    let driver = state.driver(&conn_id)?;
    let dest_columns: Vec<String> = mapping.keys().cloned().collect();

    let mut chunk = Vec::new();
    let batch_size = 1000;

    for result in rdr.records() {
        let record = result.map_err(|e| AppError::new(e.to_string()))?;
        let mut row_values = Vec::new();

        for col in &dest_columns {
            let mut val = serde_json::Value::Null;
            if let Some(src_header) = mapping.get(col) {
                if let Some(&idx) = header_map.get(src_header) {
                    if let Some(raw_str) = record.get(idx) {
                        // Attempt to parse string to numeric/boolean/null, fallback to String
                        if raw_str.is_empty() || raw_str.to_uppercase() == "NULL" {
                            val = serde_json::Value::Null;
                        } else if let Ok(i) = raw_str.parse::<i64>() {
                            val = serde_json::Value::Number(i.into());
                        } else if let Ok(f) = raw_str.parse::<f64>() {
                            if let Some(num) = serde_json::Number::from_f64(f) {
                                val = serde_json::Value::Number(num);
                            } else {
                                val = serde_json::Value::String(raw_str.to_string());
                            }
                        } else if let Ok(b) = raw_str.parse::<bool>() {
                            val = serde_json::Value::Bool(b);
                        } else {
                            val = serde_json::Value::String(raw_str.to_string());
                        }
                    }
                }
            }
            row_values.push(val);
        }

        chunk.push(row_values);
        if chunk.len() >= batch_size {
            driver
                .bulk_insert_in(namespace.as_deref(), &table, &dest_columns, chunk.clone())
                .await?;
            chunk.clear();
        }
    }

    if !chunk.is_empty() {
        driver
            .bulk_insert_in(namespace.as_deref(), &table, &dest_columns, chunk)
            .await?;
    }

    Ok(())
}

#[tauri::command]
pub async fn import_json_data(
    conn_id: String,
    table: String,
    file_path: String,
    mapping: HashMap<String, String>, // Target DB Column -> Source JSON Field Name
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Import operations are blocked.",
        ));
    }

    let file = fs::File::open(&file_path).map_err(|e| AppError::new(e.to_string()))?;
    let mut reader = std::io::BufReader::new(file);

    use std::io::BufRead;
    let mut is_json_array = false;
    {
        let buffer = reader
            .fill_buf()
            .map_err(|e| AppError::new(e.to_string()))?;
        for &b in buffer {
            if !b.is_ascii_whitespace() {
                if b == b'[' {
                    is_json_array = true;
                }
                break;
            }
        }
    }

    let driver = state.driver(&conn_id)?;
    let dest_columns: Vec<String> = mapping.keys().cloned().collect();
    let mut chunk = Vec::with_capacity(1000);
    let batch_size = 1000;

    if is_json_array {
        let json_val: serde_json::Value =
            serde_json::from_reader(reader).map_err(|e| AppError::new(e.to_string()))?;

        let items = match json_val {
            serde_json::Value::Array(arr) => arr,
            obj @ serde_json::Value::Object(_) => vec![obj],
            _ => {
                return Err(AppError::new(
                    "JSON file must contain an array or a single object",
                ))
            }
        };

        for item in items {
            if let serde_json::Value::Object(mut obj) = item {
                let mut row_values = Vec::with_capacity(dest_columns.len());
                for col in &dest_columns {
                    let val = if let Some(src_field) = mapping.get(col) {
                        obj.remove(src_field).unwrap_or(serde_json::Value::Null)
                    } else {
                        serde_json::Value::Null
                    };
                    row_values.push(val);
                }
                chunk.push(row_values);
            }

            if chunk.len() >= batch_size {
                let to_insert = std::mem::take(&mut chunk);
                driver
                    .bulk_insert_in(namespace.as_deref(), &table, &dest_columns, to_insert)
                    .await?;
            }
        }
    } else {
        for line in reader.lines() {
            let line = line.map_err(|e| AppError::new(e.to_string()))?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(serde_json::Value::Object(mut obj)) =
                serde_json::from_str::<serde_json::Value>(trimmed)
            {
                let mut row_values = Vec::with_capacity(dest_columns.len());
                for col in &dest_columns {
                    let val = if let Some(src_field) = mapping.get(col) {
                        obj.remove(src_field).unwrap_or(serde_json::Value::Null)
                    } else {
                        serde_json::Value::Null
                    };
                    row_values.push(val);
                }
                chunk.push(row_values);
            }

            if chunk.len() >= batch_size {
                let to_insert = std::mem::take(&mut chunk);
                driver
                    .bulk_insert_in(namespace.as_deref(), &table, &dest_columns, to_insert)
                    .await?;
            }
        }
    }

    if !chunk.is_empty() {
        driver
            .bulk_insert_in(namespace.as_deref(), &table, &dest_columns, chunk)
            .await?;
    }

    Ok(())
}

#[tauri::command]
pub async fn create_database_backup(
    conn_id: String,
    output_path: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let driver = state.driver(&conn_id)?;
    driver
        .backup_to_path_in(namespace.as_deref(), std::path::Path::new(&output_path))
        .await?;
    Ok(())
}

use tauri::Emitter;

#[derive(Clone, serde::Serialize)]
pub struct BackupStatusPayload {
    pub id: String,
    pub job_type: String, // "backup" | "restore"
    pub status: String,   // "running" | "completed" | "failed"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<usize>,
    pub error: Option<String>,
}

#[tauri::command]
pub fn start_database_backup(
    conn_id: String,
    output_path: String,
    db_name: Option<String>,
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<String, AppError> {
    let backup_id = uuid::Uuid::new_v4().to_string();
    let driver = state.driver(&conn_id)?;
    let app_handle_clone = app_handle.clone();
    let backup_id_clone = backup_id.clone();

    tauri::async_runtime::spawn(async move {
        // Emit running event
        let _ = app_handle_clone.emit(
            "backup-status",
            BackupStatusPayload {
                id: backup_id_clone.clone(),
                job_type: "backup".to_string(),
                status: "running".to_string(),
                progress: Some(0),
                current: None,
                total: None,
                error: None,
            },
        );

        // Run backup in the requested namespace without mutating connection-wide driver state.
        match driver
            .backup_to_path_in(db_name.as_deref(), std::path::Path::new(&output_path))
            .await
        {
            Ok(()) => {
                let _ = app_handle_clone.emit(
                    "backup-status",
                    BackupStatusPayload {
                        id: backup_id_clone.clone(),
                        job_type: "backup".to_string(),
                        status: "completed".to_string(),
                        progress: Some(100),
                        current: None,
                        total: None,
                        error: None,
                    },
                );
            }
            Err(e) => {
                let _ = app_handle_clone.emit(
                    "backup-status",
                    BackupStatusPayload {
                        id: backup_id_clone.clone(),
                        job_type: "backup".to_string(),
                        status: "failed".to_string(),
                        progress: Some(0),
                        current: None,
                        total: None,
                        error: Some(e.0),
                    },
                );
            }
        }
    });

    Ok(backup_id)
}

#[allow(dead_code)]
pub fn parse_backup_statements(content: &str) -> Vec<String> {
    parse_backup_statements_from_reader(std::io::Cursor::new(content.as_bytes()))
        .unwrap_or_default()
}

pub fn parse_backup_statements_from_reader<R: std::io::Read>(
    reader: R,
) -> Result<Vec<String>, std::io::Error> {
    use std::io::BufRead;

    let mut buf_reader = std::io::BufReader::new(reader);
    let mut statements = Vec::new();
    let mut current: Vec<u8> = Vec::new();

    let mut in_single_quote = false;
    let mut in_double_quote = false;
    let mut in_backtick = false;
    let mut in_block_comment = false;
    let mut dollar_quote_tag: Option<Vec<u8>> = None;
    let mut dollar_quote_min_len: usize = 0;

    let mut line = String::new();
    loop {
        line.clear();
        let n = buf_reader.read_line(&mut line)?;
        if n == 0 {
            break;
        }
        let bytes = line.as_bytes();
        let len = bytes.len();
        let mut i = 0;

        while i < len {
            let b = bytes[i];

            if in_block_comment {
                if b == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    in_block_comment = false;
                    i += 2;
                    continue;
                }
                i += 1;
                continue;
            }

            if in_single_quote {
                current.push(b);
                if b == b'\\' && i + 1 < len {
                    i += 1;
                    current.push(bytes[i]);
                } else if b == b'\'' {
                    if i + 1 < len && bytes[i + 1] == b'\'' {
                        i += 1;
                        current.push(bytes[i]);
                    } else {
                        in_single_quote = false;
                    }
                }
                i += 1;
                continue;
            }

            if in_double_quote {
                current.push(b);
                if b == b'\\' && i + 1 < len {
                    i += 1;
                    current.push(bytes[i]);
                } else if b == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        i += 1;
                        current.push(bytes[i]);
                    } else {
                        in_double_quote = false;
                    }
                }
                i += 1;
                continue;
            }

            if in_backtick {
                current.push(b);
                if b == b'`' {
                    if i + 1 < len && bytes[i + 1] == b'`' {
                        i += 1;
                        current.push(bytes[i]);
                    } else {
                        in_backtick = false;
                    }
                }
                i += 1;
                continue;
            }

            if let Some(ref tag) = dollar_quote_tag {
                current.push(b);
                if b == b'$' && current.len() >= dollar_quote_min_len && current.ends_with(tag) {
                    dollar_quote_tag = None;
                }
                i += 1;
                continue;
            }

            if (b == b'-' && i + 1 < len && bytes[i + 1] == b'-')
                || (b == b'/' && i + 1 < len && bytes[i + 1] == b'/')
            {
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }

            if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                in_block_comment = true;
                i += 2;
                continue;
            }

            if b == b'\'' {
                in_single_quote = true;
                current.push(b'\'');
                i += 1;
                continue;
            }

            if b == b'"' {
                in_double_quote = true;
                current.push(b'"');
                i += 1;
                continue;
            }

            if b == b'`' {
                in_backtick = true;
                current.push(b'`');
                i += 1;
                continue;
            }

            if b == b'$' {
                let mut j = i + 1;
                while j < len && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                    j += 1;
                }
                if j < len && bytes[j] == b'$' {
                    let tag = &bytes[i..=j];
                    dollar_quote_tag = Some(tag.to_vec());
                    current.extend_from_slice(tag);
                    dollar_quote_min_len = current.len() + tag.len();
                    i = j + 1;
                    continue;
                }
            }

            if b == b';' {
                push_statement(&mut statements, &current);
                current.clear();
                i += 1;
                continue;
            }

            current.push(b);
            i += 1;
        }
    }

    push_statement(&mut statements, &current);
    Ok(statements)
}

fn push_statement(statements: &mut Vec<String>, bytes: &[u8]) {
    let stmt = String::from_utf8_lossy(bytes);
    let stmt = stmt.trim();
    if !stmt.is_empty() {
        statements.push(stmt.to_string());
    }
}

#[tauri::command]
pub fn start_database_restore(
    conn_id: String,
    file_path: String,
    db_name: Option<String>,
    continue_on_error: Option<bool>,
    app_handle: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<String, AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Restore operations are blocked.",
        ));
    }
    let restore_id = uuid::Uuid::new_v4().to_string();
    let driver = state.driver(&conn_id)?;
    let app_handle_clone = app_handle.clone();
    let restore_id_clone = restore_id.clone();
    let cont_on_err = continue_on_error.unwrap_or(false);

    tauri::async_runtime::spawn(async move {
        // Emit running initial
        let _ = app_handle_clone.emit(
            "backup-status",
            BackupStatusPayload {
                id: restore_id_clone.clone(),
                job_type: "restore".to_string(),
                status: "running".to_string(),
                progress: Some(0),
                current: Some(0),
                total: Some(0),
                error: None,
            },
        );

        // Read and parse statements
        let file = match std::fs::File::open(&file_path) {
            Ok(f) => f,
            Err(e) => {
                let _ = app_handle_clone.emit(
                    "backup-status",
                    BackupStatusPayload {
                        id: restore_id_clone,
                        job_type: "restore".to_string(),
                        status: "failed".to_string(),
                        progress: Some(0),
                        current: Some(0),
                        total: Some(0),
                        error: Some(format!("Failed to open backup file: {}", e)),
                    },
                );
                return;
            }
        };

        let statements = match parse_backup_statements_from_reader(std::io::BufReader::new(file)) {
            Ok(s) => s,
            Err(e) => {
                let _ = app_handle_clone.emit(
                    "backup-status",
                    BackupStatusPayload {
                        id: restore_id_clone,
                        job_type: "restore".to_string(),
                        status: "failed".to_string(),
                        progress: Some(0),
                        current: Some(0),
                        total: Some(0),
                        error: Some(format!("Failed to parse backup file: {}", e)),
                    },
                );
                return;
            }
        };
        let total = statements.len();
        if total == 0 {
            let _ = app_handle_clone.emit(
                "backup-status",
                BackupStatusPayload {
                    id: restore_id_clone,
                    job_type: "restore".to_string(),
                    status: "completed".to_string(),
                    progress: Some(100),
                    current: Some(0),
                    total: Some(0),
                    error: None,
                },
            );
            return;
        }

        // Throttle progress events by time so fast restores don't flood the UI.
        let last_emit: Mutex<Option<Instant>> = Mutex::new(None);
        let on_progress = |current: usize| {
            let now = Instant::now();
            {
                let mut last = last_emit.lock().unwrap_or_else(PoisonError::into_inner);
                if !should_emit_restore_progress(*last, now, current == total) {
                    return;
                }
                *last = Some(now);
            }
            let current_pct = ((current * 100) / total) as u32;
            // Progress events are best-effort; a dropped one is harmless.
            let _ = app_handle_clone.emit(
                "backup-status",
                BackupStatusPayload {
                    id: restore_id_clone.clone(),
                    job_type: "restore".to_string(),
                    status: "running".to_string(),
                    progress: Some(current_pct),
                    current: Some(current),
                    total: Some(total),
                    error: None,
                },
            );
        };

        let (final_status, final_error) = match driver
            .execute_script_in(db_name.as_deref(), &statements, cont_on_err, &on_progress)
            .await
        {
            Ok(outcome) if outcome.error_count > 0 => (
                "completed",
                Some(format!(
                    "Completed with {} error(s). First error: {}",
                    outcome.error_count,
                    outcome.first_error.unwrap_or_default()
                )),
            ),
            Ok(_) => ("completed", None),
            Err(e) => ("failed", Some(e.0)),
        };

        let _ = app_handle_clone.emit(
            "backup-status",
            BackupStatusPayload {
                id: restore_id_clone,
                job_type: "restore".to_string(),
                status: final_status.to_string(),
                progress: Some(if final_status == "completed" { 100 } else { 0 }),
                current: Some(total),
                total: Some(total),
                error: final_error,
            },
        );
    });

    Ok(restore_id)
}

#[tauri::command]
pub async fn restore_database_backup(
    conn_id: String,
    file_path: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Restore operations are blocked.",
        ));
    }
    let driver = state.driver(&conn_id)?;
    let file = fs::File::open(&file_path).map_err(|e| AppError::new(e.to_string()))?;
    let statements = parse_backup_statements_from_reader(std::io::BufReader::new(file))
        .map_err(|e| AppError::new(e.to_string()))?;

    driver
        .execute_script_in(namespace.as_deref(), &statements, false, &|_| {})
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn get_csv_headers(file_path: String) -> Result<Vec<String>, AppError> {
    tokio::task::spawn_blocking(move || {
        let file = fs::File::open(&file_path).map_err(|e| AppError::new(e.to_string()))?;
        let mut rdr = csv::ReaderBuilder::new().from_reader(file);
        let headers = rdr.headers().map_err(|e| AppError::new(e.to_string()))?;
        Ok(headers.iter().map(|h| h.to_string()).collect())
    })
    .await
    .map_err(|e| AppError::new(e.to_string()))?
}

#[tauri::command]
pub async fn get_json_keys(file_path: String) -> Result<Vec<String>, AppError> {
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let file = fs::File::open(&file_path).map_err(|e| AppError::new(e.to_string()))?;
        // Read up to 64KB to find the first object without loading giant files into RAM
        let mut handle = file.take(64 * 1024);
        let mut buf = Vec::new();
        handle
            .read_to_end(&mut buf)
            .map_err(|e| AppError::new(e.to_string()))?;

        if let Some(start) = buf.iter().position(|&b| b == b'{') {
            let mut depth = 0;
            let mut in_string = false;
            let mut escape = false;
            let mut end = None;

            for (idx, &b) in buf[start..].iter().enumerate() {
                if escape {
                    escape = false;
                    continue;
                }
                if b == b'\\' {
                    escape = true;
                    continue;
                }
                if b == b'"' {
                    in_string = !in_string;
                    continue;
                }
                if !in_string {
                    if b == b'{' {
                        depth += 1;
                    } else if b == b'}' {
                        depth -= 1;
                        if depth == 0 {
                            end = Some(start + idx + 1);
                            break;
                        }
                    }
                }
            }

            if let Some(end_idx) = end {
                if let Ok(serde_json::Value::Object(map)) =
                    serde_json::from_slice::<serde_json::Value>(&buf[start..end_idx])
                {
                    return Ok(map.keys().cloned().collect());
                }
            }
        }

        // Fallback if < 64KB didn't contain full first object or was empty
        let raw = fs::read_to_string(&file_path).map_err(|e| AppError::new(e.to_string()))?;
        let json_val: serde_json::Value =
            serde_json::from_str(&raw).map_err(|e| AppError::new(e.to_string()))?;
        let first_obj = match json_val {
            serde_json::Value::Array(arr) => arr.first().cloned(),
            obj @ serde_json::Value::Object(_) => Some(obj),
            _ => None,
        };
        if let Some(serde_json::Value::Object(map)) = first_obj {
            Ok(map.keys().cloned().collect())
        } else {
            Ok(vec![])
        }
    })
    .await
    .map_err(|e| AppError::new(e.to_string()))?
}

#[tauri::command]
pub fn get_csv_headers_from_string(content: String) -> Result<Vec<String>, AppError> {
    let mut rdr = csv::ReaderBuilder::new().from_reader(content.as_bytes());
    let headers = rdr.headers().map_err(|e| AppError::new(e.to_string()))?;
    Ok(headers.iter().map(|h| h.to_string()).collect())
}

#[tauri::command]
pub fn get_json_keys_from_string(content: String) -> Result<Vec<String>, AppError> {
    let json_val: serde_json::Value =
        serde_json::from_str(&content).map_err(|e| AppError::new(e.to_string()))?;
    let first_obj = match json_val {
        serde_json::Value::Array(arr) => arr.first().cloned(),
        obj @ serde_json::Value::Object(_) => Some(obj),
        _ => None,
    };
    if let Some(serde_json::Value::Object(map)) = first_obj {
        Ok(map.keys().cloned().collect())
    } else {
        Ok(vec![])
    }
}

#[tauri::command]
pub async fn import_raw_csv_data(
    conn_id: String,
    table: String,
    content: String,
    mapping: HashMap<String, String>,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let temp_dir = std::env::temp_dir();
    let temp_file = temp_dir.join(format!("import_{}.csv", uuid::Uuid::new_v4()));
    fs::write(&temp_file, &content).map_err(|e| AppError::new(e.to_string()))?;

    let res = import_csv_data(
        conn_id,
        table,
        temp_file.to_string_lossy().to_string(),
        mapping,
        namespace,
        state,
    )
    .await;
    let _ = fs::remove_file(temp_file);
    res
}

#[tauri::command]
pub async fn import_raw_json_data(
    conn_id: String,
    table: String,
    content: String,
    mapping: HashMap<String, String>,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let temp_dir = std::env::temp_dir();
    let temp_file = temp_dir.join(format!("import_{}.json", uuid::Uuid::new_v4()));
    fs::write(&temp_file, &content).map_err(|e| AppError::new(e.to_string()))?;

    let res = import_json_data(
        conn_id,
        table,
        temp_file.to_string_lossy().to_string(),
        mapping,
        namespace,
        state,
    )
    .await;
    let _ = fs::remove_file(temp_file);
    res
}

/// Minimum gap between restore progress events (mirrors export/job.rs PROGRESS_INTERVAL).
const RESTORE_PROGRESS_INTERVAL: Duration = Duration::from_millis(200);

/// Emit the first event, the final event, and otherwise at most once per interval.
fn should_emit_restore_progress(last_emit: Option<Instant>, now: Instant, is_final: bool) -> bool {
    is_final || last_emit.is_none_or(|last| now.duration_since(last) >= RESTORE_PROGRESS_INTERVAL)
}

#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn restore_progress_emits_first_final_and_after_interval_only() {
        let t0 = std::time::Instant::now();
        let soon = t0 + std::time::Duration::from_millis(50);
        let later = t0 + RESTORE_PROGRESS_INTERVAL;

        assert!(should_emit_restore_progress(None, t0, false));
        assert!(!should_emit_restore_progress(Some(t0), soon, false));
        assert!(should_emit_restore_progress(Some(t0), soon, true));
        assert!(should_emit_restore_progress(Some(t0), later, false));
    }

    #[test]
    fn test_parse_backup_statements_sql() {
        let sql = r#"
        -- Header comment
        CREATE TABLE users (id INT, name VARCHAR(100));
        /* Block comment */
        INSERT INTO users (id, name) VALUES (1, 'Hello; World');
        INSERT INTO users (id, name) VALUES (2, 'Escaped '' quote');
        "#;
        let stmts = parse_backup_statements(sql);
        assert_eq!(stmts.len(), 3);
        assert_eq!(stmts[0], "CREATE TABLE users (id INT, name VARCHAR(100))");
        assert_eq!(
            stmts[1],
            "INSERT INTO users (id, name) VALUES (1, 'Hello; World')"
        );
        assert_eq!(
            stmts[2],
            "INSERT INTO users (id, name) VALUES (2, 'Escaped '' quote')"
        );
    }

    #[test]
    fn test_parse_backup_statements_mongo() {
        let mongo = r#"
        // EasyDatabase MongoDB Logical Backup
        // Date: 2026-09-23
        // Collection: users
        db.users.insert({"name": "Alice"});
        db.users.insert({"name": "Bob", "nested": {"key;": "value"}});
        "#;
        let stmts = parse_backup_statements(mongo);
        assert_eq!(stmts.len(), 2);
        assert_eq!(stmts[0], "db.users.insert({\"name\": \"Alice\"})");
        assert_eq!(
            stmts[1],
            "db.users.insert({\"name\": \"Bob\", \"nested\": {\"key;\": \"value\"}})"
        );
    }

    #[test]
    fn test_parse_backup_statements_from_reader_complex_and_chunked() {
        let sql = r#"
        -- Multi-statement SQL with quotes, backticks, dollar quotes, and comments
        CREATE TABLE "my""table;1" (`col``;1` INT, "col;2" TEXT);
        /* Multi-line
           block comment; with semicolons;
        */
        INSERT INTO "my""table;1" VALUES (1, 'it''s a; test');
        DO $body$
        BEGIN
            PERFORM 1; -- comment inside dollar quote;
        END
        $body$;
        "#;

        struct TinyChunkReader<'a> {
            data: &'a [u8],
            pos: usize,
        }
        impl std::io::Read for TinyChunkReader<'_> {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if self.pos >= self.data.len() {
                    return Ok(0);
                }
                let n = std::cmp::min(buf.len(), std::cmp::min(3, self.data.len() - self.pos));
                buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
                self.pos += n;
                Ok(n)
            }
        }

        let from_str = parse_backup_statements(sql);
        let from_reader = parse_backup_statements_from_reader(TinyChunkReader {
            data: sql.as_bytes(),
            pos: 0,
        })
        .expect("reader parse should succeed");

        assert_eq!(from_str, from_reader);
        assert_eq!(from_reader.len(), 3);
        assert_eq!(
            from_reader[0],
            "CREATE TABLE \"my\"\"table;1\" (`col``;1` INT, \"col;2\" TEXT)"
        );
        assert_eq!(
            from_reader[1],
            "INSERT INTO \"my\"\"table;1\" VALUES (1, 'it''s a; test')"
        );
        assert!(from_reader[2].starts_with("DO $body$"));
        assert!(from_reader[2].ends_with("$body$"));

        let dollar_param = "CREATE FUNCTION f(int) RETURNS text AS $$$1;$$ LANGUAGE sql; SELECT 1;";
        let stmts = parse_backup_statements(dollar_param);
        assert_eq!(
            stmts,
            vec![
                "CREATE FUNCTION f(int) RETURNS text AS $$$1;$$ LANGUAGE sql",
                "SELECT 1"
            ]
        );
    }
}
