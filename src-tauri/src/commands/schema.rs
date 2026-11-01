use crate::{
    error::AppError,
    model::{
        CatalogEntry, ColumnInfo, ForeignKeyInfo, IndexInfo, RefactorPreview, SchemaInfo,
        TableInfo, TableListing, TableSchemaInfo,
    },
    state::AppState,
};
use tauri::State;

#[tauri::command]
pub async fn list_databases(
    conn_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<String>, AppError> {
    state.driver(&conn_id)?.list_databases().await
}
#[tauri::command]
pub async fn list_schemas(
    conn_id: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<SchemaInfo>, AppError> {
    state
        .driver(&conn_id)?
        .list_schemas_in(namespace.as_deref())
        .await
}
#[tauri::command]
pub async fn list_tables(
    conn_id: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<TableInfo>, AppError> {
    state
        .driver(&conn_id)?
        .list_tables_in(namespace.as_deref())
        .await
}
/// Tables for the explorer, with a flag when the engine capped the list (Redis SCAN).
#[tauri::command]
pub async fn list_table_listing(
    conn_id: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<TableListing, AppError> {
    state
        .driver(&conn_id)?
        .list_table_listing_in(namespace.as_deref())
        .await
}
#[tauri::command]
pub async fn list_catalog(
    conn_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<CatalogEntry>, AppError> {
    state.driver(&conn_id)?.list_catalog().await
}
#[tauri::command]
pub async fn describe_table(
    conn_id: String,
    table: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<ColumnInfo>, AppError> {
    state
        .driver(&conn_id)?
        .describe_table_in(namespace.as_deref(), &table)
        .await
}
#[tauri::command]
pub async fn describe_schema(
    conn_id: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<TableSchemaInfo>, AppError> {
    state
        .driver(&conn_id)?
        .describe_schema_in(namespace.as_deref())
        .await
}
#[tauri::command]
pub async fn list_indexes(
    conn_id: String,
    table: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<IndexInfo>, AppError> {
    state
        .driver(&conn_id)?
        .list_indexes_in(namespace.as_deref(), &table)
        .await
}
#[tauri::command]
pub async fn list_foreign_keys(
    conn_id: String,
    table: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<ForeignKeyInfo>, AppError> {
    state
        .driver(&conn_id)?
        .list_foreign_keys_in(namespace.as_deref(), &table)
        .await
}
#[tauri::command]
pub async fn list_all_foreign_keys(
    conn_id: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<std::collections::HashMap<String, Vec<ForeignKeyInfo>>, AppError> {
    state
        .driver(&conn_id)?
        .list_all_foreign_keys_in(namespace.as_deref())
        .await
}

fn sanitize_name(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn er_layout_path(conn_id: &str, database: Option<&str>) -> Result<std::path::PathBuf, AppError> {
    let dir = dirs::config_dir()
        .ok_or_else(|| AppError::new("Cannot determine config directory"))?
        .join("easydatabase")
        .join("diagrams");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::new(e.to_string()))?;

    let safe_conn_id = sanitize_name(conn_id);
    let filename = match database {
        Some(db) if !db.trim().is_empty() => {
            let safe_db = sanitize_name(db.trim());
            format!("conn_{}_{}.json", safe_conn_id, safe_db)
        }
        _ => format!("conn_{}.json", safe_conn_id),
    };
    let path = dir.join(filename);
    if path.parent() != Some(dir.as_path()) {
        return Err(AppError::new(
            "Invalid connection or database name for ER layout path",
        ));
    }
    Ok(path)
}

#[tauri::command]
pub async fn load_er_layout(
    conn_id: String,
    database: Option<String>,
) -> Result<Option<String>, AppError> {
    let path = er_layout_path(&conn_id, database.as_deref())?;
    if path.exists() {
        let content = std::fs::read_to_string(&path).map_err(|e| AppError::new(e.to_string()))?;
        return Ok(Some(content));
    }
    // Fallback to legacy path without database name if specific db layout does not exist
    if database.is_some() {
        let fallback_path = er_layout_path(&conn_id, None)?;
        if fallback_path.exists() {
            let content = std::fs::read_to_string(&fallback_path)
                .map_err(|e| AppError::new(e.to_string()))?;
            return Ok(Some(content));
        }
    }
    Ok(None)
}

#[tauri::command]
pub async fn save_er_layout(
    conn_id: String,
    layout_json: String,
    database: Option<String>,
) -> Result<(), AppError> {
    let path = er_layout_path(&conn_id, database.as_deref())?;
    std::fs::write(&path, layout_json).map_err(|e| AppError::new(e.to_string()))?;
    Ok(())
}

fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[tauri::command]
pub async fn open_er_popout_window(
    app: tauri::AppHandle,
    conn_id: String,
    db_type: String,
    database: Option<String>,
) -> Result<String, AppError> {
    use tauri::Manager;

    let safe_conn = sanitize_name(&conn_id);
    let safe_db = database
        .as_deref()
        .map(sanitize_name)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "default".to_string());
    let label = format!("er-popout-{safe_conn}-{safe_db}");

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let mut query = format!(
        "index.html?er_popout=1&connId={}&dbType={}",
        encode_uri_component(&conn_id),
        encode_uri_component(&db_type)
    );
    if let Some(db) = database.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push_str(&format!("&database={}", encode_uri_component(db)));
    }

    let title_db = database
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&db_type);
    let title = format!("ER Diagram — {title_db}");

    tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(query.into()))
        .title(&title)
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 560.0)
        .resizable(true)
        .build()
        .map_err(|e| AppError::new(format!("Failed to open ER popout window: {e}")))?;

    Ok(label)
}

#[tauri::command]
pub async fn get_refactor_preview(
    conn_id: String,
    table: String,
    column: Option<String>,
    new_name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<RefactorPreview, AppError> {
    state
        .driver(&conn_id)?
        .get_refactor_preview_in(namespace.as_deref(), &table, column.as_deref(), &new_name)
        .await
}

#[tauri::command]
pub async fn execute_refactor(
    conn_id: String,
    ddl: String,
    table: String,
    column: Option<String>,
    new_name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Schema refactoring is blocked.",
        ));
    }
    let driver = state.driver(&conn_id)?;
    let preview = driver
        .get_refactor_preview_in(namespace.as_deref(), &table, column.as_deref(), &new_name)
        .await?;
    if preview.generated_ddl != ddl {
        return Err(AppError::new(
            "Refactor preview changed. Generate and review a new preview.",
        ));
    }
    driver
        .execute_schema_script_in(namespace.as_deref(), &ddl)
        .await
}

#[tauri::command]
pub async fn execute_schema_script(
    conn_id: String,
    sql: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Schema changes are blocked.",
        ));
    }
    state
        .driver(&conn_id)?
        .execute_schema_script_in(namespace.as_deref(), &sql)
        .await
}

#[tauri::command]
pub async fn clear_table(
    conn_id: String,
    table: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Clearing table data is blocked.",
        ));
    }
    state
        .driver(&conn_id)?
        .clear_table_in(namespace.as_deref(), &table)
        .await
}

#[tauri::command]
pub async fn drop_table(
    conn_id: String,
    table: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Dropping tables is blocked.",
        ));
    }
    state
        .driver(&conn_id)?
        .drop_table_in(namespace.as_deref(), &table)
        .await
}
