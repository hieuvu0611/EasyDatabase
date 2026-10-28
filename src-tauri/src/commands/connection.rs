use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use tauri::State;

use crate::{
    drivers,
    error::AppError,
    model::{ConnectionConfig, ConnectionMeta},
    state::{AppState, ConnectionHandle},
};

fn hex_decode(s: &str) -> Option<String> {
    if s.len() % 2 != 0 || !s.is_ascii() {
        return None;
    }
    let mut bytes = Vec::new();
    for i in (0..s.len()).step_by(2) {
        let hex = &s[i..i + 2];
        let byte = u8::from_str_radix(hex, 16).ok()?;
        bytes.push(byte);
    }
    String::from_utf8(bytes).ok()
}

fn mask_connection_secrets(config: &mut ConnectionConfig) {
    if !config.connection_string.is_empty() {
        config.connection_string = "KEYCHAIN_STORED".to_string();
    }
    if !config.password.is_empty() {
        config.password = "KEYCHAIN_STORED".to_string();
    }
    if let Some(ssh) = &mut config.ssh_tunnel {
        for secret in [&mut ssh.password, &mut ssh.key_passphrase] {
            if secret.as_ref().is_some_and(|value| !value.is_empty()) {
                *secret = Some("KEYCHAIN_STORED".to_string());
            }
        }
    }
}

fn config_path() -> Result<PathBuf, AppError> {
    // Allow test override via environment variable
    let dir = if let Ok(custom_dir) = std::env::var("TOOLSQL_TEST_CONFIG_DIR") {
        PathBuf::from(custom_dir)
    } else {
        dirs::config_dir()
            .ok_or_else(|| AppError::new("Cannot determine config directory"))?
            .join("easydatabase")
    };
    fs::create_dir_all(&dir).map_err(|e| AppError::new(e.to_string()))?;
    Ok(dir.join("connections.json"))
}

fn retrieve_secret(key_id: &str, incoming: &str) -> Result<String, AppError> {
    let (conn_id, key_suffix) = match key_id.split_once(':') {
        Some((id, suffix)) => (id, suffix),
        None => (key_id, "password"),
    };

    if incoming == "KEYCHAIN_STORED" {
        let _guard = crate::credentials::lock_config()?;
        let path = config_path()?;
        let raw = fs::read_to_string(&path)
            .map_err(|_| AppError::new("Cannot read saved connection credentials"))?;
        let configs: Vec<ConnectionConfig> = serde_json::from_str(&raw)
            .map_err(|_| AppError::new("Cannot parse saved connection credentials"))?;
        let saved = configs
            .iter()
            .find(|c| c.id == conn_id)
            .ok_or_else(|| AppError::new("Saved connection credential was not found"))?;
        let stored = match key_suffix {
            "password" => Some(saved.password.as_str()),
            "connection_string" => Some(saved.connection_string.as_str()),
            "ssh_password" => saved
                .ssh_tunnel
                .as_ref()
                .and_then(|s| s.password.as_deref()),
            "ssh_passphrase" | "ssh_key_passphrase" => saved
                .ssh_tunnel
                .as_ref()
                .and_then(|s| s.key_passphrase.as_deref()),
            _ => None,
        }
        .ok_or_else(|| AppError::new("Saved connection credential was not found"))?;
        if crate::credentials::is_reference(stored) {
            return crate::credentials::read(stored);
        }
        if stored != "KEYCHAIN_STORED" {
            return decode_connection_secret(stored);
        }
        let read = |account: &str| {
            keyring::Entry::new("easydatabase", account).and_then(|entry| entry.get_password())
        };
        match read(key_id) {
            Ok(value) => Ok(value),
            Err(keyring::Error::NoEntry) if key_suffix == "ssh_key_passphrase" => {
                read(&format!("{conn_id}:ssh_passphrase")).map_err(|_| {
                    AppError::new(
                        "Cannot read saved connection credential from the system keychain",
                    )
                })
            }
            Err(_) => Err(AppError::new(
                "Cannot read saved connection credential from the system keychain",
            )),
        }
    } else {
        Ok(incoming.to_string())
    }
}

fn decode_connection_secret(value: &str) -> Result<String, AppError> {
    match value.strip_prefix("HEX:") {
        Some(hex) => hex_decode(hex)
            .ok_or_else(|| AppError::new("Cannot decode saved connection credential")),
        None => Ok(value.to_string()),
    }
}

fn resolve_connection_string(config: &mut ConnectionConfig) -> Result<(), AppError> {
    // SQL drivers build connections from the individual fields, not this URI.
    if !drivers::uses_connection_string(&config.db_type) {
        config.connection_string.clear();
    } else if config.connection_string == "KEYCHAIN_STORED" {
        config.connection_string = retrieve_secret(
            &format!("{}:connection_string", config.id),
            &config.connection_string,
        )?;
    }
    Ok(())
}

fn rewrite_uri_host_port(uri: &str, new_host: &str, new_port: u16) -> String {
    let Some(scheme_end) = uri.find("://") else {
        return uri.to_string();
    };
    let after_scheme = &uri[scheme_end + 3..];
    let auth_end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..auth_end];
    let path_and_query = &after_scheme[auth_end..];

    if let Some(at_idx) = authority.rfind('@') {
        let userinfo = &authority[..=at_idx];
        format!(
            "{}{}{}:{}{}",
            &uri[..scheme_end + 3],
            userinfo,
            new_host,
            new_port,
            path_and_query
        )
    } else {
        format!(
            "{}{}:{}{}",
            &uri[..scheme_end + 3],
            new_host,
            new_port,
            path_and_query
        )
    }
}

fn extract_uri_host_port(uri: &str, default_port: u16) -> Option<(String, u16)> {
    let scheme_end = uri.find("://")?;
    let after_scheme = &uri[scheme_end + 3..];
    let auth_end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..auth_end];
    let host_port = match authority.rfind('@') {
        Some(at_idx) => &authority[at_idx + 1..],
        None => authority,
    };
    let first_host_port = host_port.split(',').next()?.trim();
    if first_host_port.is_empty() {
        return None;
    }
    if let Some(after_bracket) = first_host_port.strip_prefix('[') {
        let (ipv6_host, rest) = after_bracket.split_once(']')?;
        if let Some(port_str) = rest.strip_prefix(':') {
            if let Ok(port) = port_str.parse::<u16>() {
                return Some((ipv6_host.to_string(), port));
            }
        }
        return Some((ipv6_host.to_string(), default_port));
    }
    if let Some((h, p)) = first_host_port.rsplit_once(':') {
        if let Ok(port) = p.parse::<u16>() {
            return Some((h.to_string(), port));
        }
    }
    Some((first_host_port.to_string(), default_port))
}

// --- Persist commands ---

fn stage_secret_with(
    value: &str,
    existing: Option<&str>,
    migrate: bool,
    store: &impl Fn(&str) -> Result<String, AppError>,
) -> Result<String, AppError> {
    let legacy = migrate || value == "KEYCHAIN_STORED";
    let value = if value == "KEYCHAIN_STORED" {
        existing.ok_or_else(|| AppError::new("Saved connection credential was not found"))?
    } else {
        value
    };
    if value.is_empty()
        || (legacy && (value == "KEYCHAIN_STORED" || crate::credentials::is_reference(value)))
    {
        return Ok(value.to_string());
    }
    if legacy {
        store(&decode_connection_secret(value)?)
    } else {
        store(value)
    }
}

fn secure_connection(
    config: &mut ConnectionConfig,
    existing: Option<&ConnectionConfig>,
    migrate: bool,
    store: &impl Fn(&str) -> Result<String, AppError>,
) -> Result<bool, AppError> {
    let mut deferred = false;
    // Older PostgreSQL/MySQL forms carried this unused MongoDB default.
    if !drivers::uses_connection_string(&config.db_type)
        && config.connection_string == "mongodb://localhost:27017"
    {
        config.connection_string.clear();
    }
    config.password = stage_secret_with(
        &config.password,
        existing.map(|c| c.password.as_str()),
        migrate,
        store,
    )?;
    let old_uri = existing.map(|c| c.connection_string.as_str());
    let value = if config.connection_string == "KEYCHAIN_STORED" {
        old_uri.ok_or_else(|| AppError::new("Saved connection credential was not found"))?
    } else {
        config.connection_string.as_str()
    };
    let legacy_unused = !drivers::uses_connection_string(&config.db_type)
        && (migrate || config.connection_string == "KEYCHAIN_STORED")
        && !value.is_empty()
        && value != "KEYCHAIN_STORED"
        && !crate::credentials::is_reference(value);
    if legacy_unused {
        match decode_connection_secret(value).and_then(|decoded| store(&decoded)) {
            Ok(reference) => config.connection_string = reference,
            Err(_) => {
                config.connection_string = value.to_string();
                deferred = true;
            }
        }
    } else {
        config.connection_string =
            stage_secret_with(&config.connection_string, old_uri, migrate, store)?;
    }
    if let Some(ssh) = &mut config.ssh_tunnel {
        let previous = existing.and_then(|c| c.ssh_tunnel.as_ref());
        if let Some(value) = &ssh.password {
            ssh.password = Some(stage_secret_with(
                value,
                previous.and_then(|s| s.password.as_deref()),
                migrate,
                store,
            )?);
        }
        if let Some(value) = &ssh.key_passphrase {
            ssh.key_passphrase = Some(stage_secret_with(
                value,
                previous.and_then(|s| s.key_passphrase.as_deref()),
                migrate,
                store,
            )?);
        }
    }
    Ok(deferred)
}

#[derive(Serialize)]
pub struct SavedConnectionResult {
    pub connection: ConnectionConfig,
    pub migration_deferred: bool,
}

#[derive(Serialize)]
pub struct SavedConnectionsResult {
    pub connections: Vec<ConnectionConfig>,
    pub migration_deferred: bool,
}

fn connection_references(config: &ConnectionConfig) -> Vec<String> {
    let mut values = vec![config.password.clone(), config.connection_string.clone()];
    if let Some(ssh) = &config.ssh_tunnel {
        values.extend(ssh.password.iter().cloned());
        values.extend(ssh.key_passphrase.iter().cloned());
    }
    values
}

fn remove_old_legacy_credentials(
    old: &ConnectionConfig,
    new: Option<&ConnectionConfig>,
) -> Result<(), AppError> {
    if old.password == "KEYCHAIN_STORED" && new.is_none_or(|c| c.password != "KEYCHAIN_STORED") {
        crate::credentials::delete_legacy(&old.id)?;
    }
    if let Some(ssh) = &old.ssh_tunnel {
        let next = new.and_then(|c| c.ssh_tunnel.as_ref());
        if ssh.password.as_deref() == Some("KEYCHAIN_STORED")
            && next.and_then(|s| s.password.as_deref()) != Some("KEYCHAIN_STORED")
        {
            crate::credentials::delete_legacy(&format!("{}:ssh_password", old.id))?;
        }
        if ssh.key_passphrase.as_deref() == Some("KEYCHAIN_STORED")
            && next.and_then(|s| s.key_passphrase.as_deref()) != Some("KEYCHAIN_STORED")
        {
            crate::credentials::delete_legacy(&format!("{}:ssh_key_passphrase", old.id))?;
            crate::credentials::delete_legacy(&format!("{}:ssh_passphrase", old.id))?;
        }
    }
    Ok(())
}

fn load_connection_file(path: &std::path::Path) -> Result<Vec<ConnectionConfig>, AppError> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path)
        .map_err(|e| AppError::new(format!("Cannot read saved connections: {e}")))?;
    serde_json::from_str(&raw)
        .map_err(|e| AppError::new(format!("Cannot parse saved connections: {e}")))
}

fn save_connection_with_status_inner(
    mut config: ConnectionConfig,
) -> Result<SavedConnectionResult, AppError> {
    let _guard = crate::credentials::lock_config()?;
    let path = config_path()?;
    let mut configs = load_connection_file(&path)?;
    let existing = configs.iter().find(|c| c.id == config.id).cloned();
    let staged = crate::credentials::StagedCredentials::new();
    let migration_deferred = secure_connection(&mut config, existing.as_ref(), false, &|value| {
        staged.store(value)
    })?;
    if let Some(previous) = configs.iter_mut().find(|c| c.id == config.id) {
        *previous = config.clone();
    } else {
        configs.push(config.clone());
    }
    let json = serde_json::to_string_pretty(&configs).map_err(|e| AppError::new(e.to_string()))?;
    crate::credentials::write_config(&path, &json)?;
    staged.commit();
    if let Some(existing) = existing {
        crate::credentials::delete_obsolete(
            &connection_references(&existing),
            &connection_references(&config),
        )?;
        remove_old_legacy_credentials(&existing, Some(&config))?;
    }
    mask_connection_secrets(&mut config);
    Ok(SavedConnectionResult {
        connection: config,
        migration_deferred,
    })
}

#[tauri::command]
pub async fn save_connection_with_status(
    config: ConnectionConfig,
) -> Result<SavedConnectionResult, AppError> {
    save_connection_with_status_inner(config)
}

#[tauri::command]
pub async fn save_connection(config: ConnectionConfig) -> Result<ConnectionConfig, AppError> {
    let result = save_connection_with_status_inner(config)?;
    if result.migration_deferred {
        eprintln!(
            "An unused legacy connection URI remains unencrypted; keychain migration was deferred"
        );
    }
    Ok(result.connection)
}

fn load_saved_connections_with_status_inner() -> Result<SavedConnectionsResult, AppError> {
    let _guard = crate::credentials::lock_config()?;
    let path = config_path()?;
    let mut configs = load_connection_file(&path)?;
    let old = configs.clone();
    let staged = crate::credentials::StagedCredentials::new();
    let mut migration_deferred = false;
    for (config, previous) in configs.iter_mut().zip(&old) {
        migration_deferred |=
            secure_connection(config, Some(previous), true, &|value| staged.store(value))?;
    }
    let old_json = serde_json::to_string(&old).map_err(|e| AppError::new(e.to_string()))?;
    let new_json = serde_json::to_string(&configs).map_err(|e| AppError::new(e.to_string()))?;
    if old_json != new_json {
        let json =
            serde_json::to_string_pretty(&configs).map_err(|e| AppError::new(e.to_string()))?;
        crate::credentials::write_config(&path, &json)?;
    }
    staged.commit();
    for config in &mut configs {
        mask_connection_secrets(config);
    }
    Ok(SavedConnectionsResult {
        connections: configs,
        migration_deferred,
    })
}

#[tauri::command]
pub async fn load_saved_connections_with_status() -> Result<SavedConnectionsResult, AppError> {
    load_saved_connections_with_status_inner()
}

#[tauri::command]
pub async fn load_saved_connections() -> Result<Vec<ConnectionConfig>, AppError> {
    let result = load_saved_connections_with_status_inner()?;
    if result.migration_deferred {
        eprintln!(
            "An unused legacy connection URI remains unencrypted; keychain migration was deferred"
        );
    }
    Ok(result.connections)
}

#[tauri::command]
pub async fn delete_saved_connection(id: String) -> Result<(), AppError> {
    let _guard = crate::credentials::lock_config()?;
    let path = config_path()?;
    if !path.exists() {
        return Ok(());
    }
    let raw = fs::read_to_string(&path).map_err(|e| AppError::new(e.to_string()))?;
    let mut configs: Vec<ConnectionConfig> =
        serde_json::from_str(&raw).map_err(|e| AppError::new(e.to_string()))?;

    let existing = configs.iter().find(|c| c.id == id).cloned();
    configs.retain(|c| c.id != id);
    let json = serde_json::to_string_pretty(&configs).map_err(|e| AppError::new(e.to_string()))?;
    crate::credentials::write_config(&path, &json)?;
    if let Some(existing) = existing {
        crate::credentials::delete_obsolete(&connection_references(&existing), &[])?;
        remove_old_legacy_credentials(&existing, None)?;
    }
    Ok(())
}

// --- Session commands ---

pub async fn connect_internal(
    mut config: ConnectionConfig,
    state: &AppState,
) -> Result<ConnectionMeta, AppError> {
    config.password = retrieve_secret(&config.id, &config.password)?;
    resolve_connection_string(&mut config)?;

    let mut ssh_handle = None;
    let mut target_config = config.clone();

    if let Some(ref mut ssh_config) = target_config.ssh_tunnel {
        if let Some(ref pwd) = ssh_config.password {
            ssh_config.password = Some(retrieve_secret(
                &format!("{}:ssh_password", config.id),
                pwd,
            )?);
        }
        if let Some(ref pass) = ssh_config.key_passphrase {
            ssh_config.key_passphrase = Some(retrieve_secret(
                &format!("{}:ssh_key_passphrase", config.id),
                pass,
            )?);
        }
        if ssh_config.enabled {
            let (remote_host, remote_port) = if !config.host.trim().is_empty() {
                (config.host.clone(), config.port)
            } else {
                let default_port = if config.port != 0 {
                    config.port
                } else if config.db_type == "mongodb" {
                    27017
                } else {
                    6379
                };
                extract_uri_host_port(&config.connection_string, default_port)
                    .unwrap_or_else(|| (config.host.clone(), default_port))
            };
            let handle =
                crate::db::ssh::start_ssh_tunnel(ssh_config, &remote_host, remote_port).await?;
            target_config.host = "127.0.0.1".to_string();
            target_config.port = handle.local_port;
            if !target_config.connection_string.is_empty() {
                target_config.connection_string = rewrite_uri_host_port(
                    &target_config.connection_string,
                    "127.0.0.1",
                    handle.local_port,
                );
            }
            ssh_handle = Some(handle);
        }
    }

    let driver = drivers::connect(&target_config).await?;
    let meta = ConnectionMeta {
        id: config.id.clone(),
        name: config.name.clone(),
        db_type: config.db_type.clone(),
    };
    let read_only = config
        .advanced
        .as_ref()
        .map(|a| a.read_only)
        .unwrap_or(false);
    state
        .connections
        .lock()
        .map_err(|_| AppError::new("Connections mutex poisoned"))?
        .insert(
            config.id.clone(),
            ConnectionHandle {
                meta: meta.clone(),
                driver,
                read_only,
                ssh_tunnel: ssh_handle,
            },
        );
    Ok(meta)
}

#[tauri::command]
pub async fn connect(
    config: ConnectionConfig,
    state: State<'_, AppState>,
) -> Result<ConnectionMeta, AppError> {
    connect_internal(config, &state).await
}

#[tauri::command]
pub async fn test_connection(mut config: ConnectionConfig) -> Result<bool, AppError> {
    config.password = retrieve_secret(&config.id, &config.password)?;
    resolve_connection_string(&mut config)?;

    let mut _ssh_handle = None;
    let mut target_config = config.clone();

    if let Some(ref mut ssh_config) = target_config.ssh_tunnel {
        if let Some(ref pwd) = ssh_config.password {
            ssh_config.password = Some(retrieve_secret(
                &format!("{}:ssh_password", config.id),
                pwd,
            )?);
        }
        if let Some(ref pass) = ssh_config.key_passphrase {
            ssh_config.key_passphrase = Some(retrieve_secret(
                &format!("{}:ssh_key_passphrase", config.id),
                pass,
            )?);
        }
        if ssh_config.enabled {
            let (remote_host, remote_port) = if !config.host.trim().is_empty() {
                (config.host.clone(), config.port)
            } else {
                let default_port = if config.port != 0 {
                    config.port
                } else if config.db_type == "mongodb" {
                    27017
                } else {
                    6379
                };
                extract_uri_host_port(&config.connection_string, default_port)
                    .unwrap_or_else(|| (config.host.clone(), default_port))
            };
            let handle =
                crate::db::ssh::start_ssh_tunnel(ssh_config, &remote_host, remote_port).await?;
            target_config.host = "127.0.0.1".to_string();
            target_config.port = handle.local_port;
            if !target_config.connection_string.is_empty() {
                target_config.connection_string = rewrite_uri_host_port(
                    &target_config.connection_string,
                    "127.0.0.1",
                    handle.local_port,
                );
            }
            _ssh_handle = Some(handle);
        }
    }

    let driver = drivers::connect(&target_config).await?;
    driver.ping().await?;

    // ssh_handle drops here and closes the SSH tunnel after the ping test
    Ok(true)
}

#[tauri::command]
pub async fn switch_mongo_db(
    conn_id: String,
    db_name: String,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let driver = state.driver(&conn_id)?;
    driver.set_database(&db_name).await
}

pub fn disconnect_internal(id: &str, state: &AppState) -> Result<(), AppError> {
    state
        .connections
        .lock()
        .map_err(|_| AppError::new("Connections mutex poisoned"))?
        .remove(id);
    Ok(())
}

#[tauri::command]
pub async fn disconnect(id: String, state: State<'_, AppState>) -> Result<(), AppError> {
    disconnect_internal(&id, &state)
}

#[tauri::command]
pub async fn list_connections(state: State<'_, AppState>) -> Result<Vec<ConnectionMeta>, AppError> {
    let conns = state
        .connections
        .lock()
        .map_err(|_| AppError::new("Connections mutex poisoned"))?;
    Ok(conns.values().map(|h| h.meta.clone()).collect())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    fn test_config() -> ConnectionConfig {
        ConnectionConfig {
            id: "test-id-1".into(),
            name: "Test Connection".into(),
            db_type: "postgres".into(),
            host: "localhost".into(),
            port: 5432,
            database: "testdb".into(),
            username: "testuser".into(),
            password: "testpass".into(),
            connection_string: String::new(),
            ssh_tunnel: None,
            ssl: None,
            advanced: None,
            schema_filter: None,
            group: None,
        }
    }

    fn test_config2() -> ConnectionConfig {
        ConnectionConfig {
            id: "test-id-2".into(),
            name: "Test Connection 2".into(),
            db_type: "mysql".into(),
            host: "localhost".into(),
            port: 3306,
            database: "testdb2".into(),
            username: "testuser2".into(),
            password: "testpass2".into(),
            connection_string: String::new(),
            ssh_tunnel: None,
            ssl: None,
            advanced: None,
            schema_filter: None,
            group: None,
        }
    }

    #[test]
    fn masks_database_and_ssh_secrets_without_changing_empty_fields() {
        let mut config = test_config();
        config.ssh_tunnel = Some(crate::model::SshTunnelConfig {
            password: Some("HEX:736563726574".into()),
            key_passphrase: Some("passphrase".into()),
            ..Default::default()
        });
        mask_connection_secrets(&mut config);
        let ssh = config.ssh_tunnel.unwrap();
        assert_eq!(config.password, "KEYCHAIN_STORED");
        assert_eq!(ssh.password.as_deref(), Some("KEYCHAIN_STORED"));
        assert_eq!(ssh.key_passphrase.as_deref(), Some("KEYCHAIN_STORED"));

        let mut empty = test_config();
        empty.password.clear();
        empty.ssh_tunnel = Some(Default::default());
        mask_connection_secrets(&mut empty);
        assert!(empty.password.is_empty());
        assert!(empty.ssh_tunnel.unwrap().password.is_none());
    }

    #[test]
    fn legacy_connection_secret_decoding_rejects_invalid_data() {
        assert_eq!(decode_connection_secret("HEX:74657374").unwrap(), "test");
        assert!(decode_connection_secret("HEX:zz").is_err());
        assert!(decode_connection_secret("HEX:é").is_err());
    }

    #[test]
    fn ignores_unused_legacy_mongodb_default_without_accessing_keychain() {
        for engine in ["postgres", "mysql"] {
            let mut config = test_config();
            config.db_type = engine.into();
            config.password.clear();
            config.connection_string = "mongodb://localhost:27017".into();
            let existing = config.clone();
            secure_connection(&mut config, Some(&existing), true, &|_| {
                Err(AppError::new("keychain unavailable"))
            })
            .unwrap();
            assert!(config.connection_string.is_empty());
        }
    }

    #[test]
    fn sql_connections_do_not_resolve_an_unused_saved_uri() {
        for engine in ["postgres", "mysql"] {
            let mut config = test_config();
            config.db_type = engine.into();
            config.connection_string = "KEYCHAIN_STORED".into();
            resolve_connection_string(&mut config).unwrap();
            assert!(config.connection_string.is_empty());
        }
    }

    #[test]
    fn stages_legacy_secrets_and_preserves_original_on_failure() {
        let mut original = test_config();
        original.db_type = "mongodb".into();
        original.password = "HEX:7465737470617373".into();
        original.connection_string = "mongodb://user:secret@host/db".into();
        let mut candidate = original.clone();
        let calls = std::cell::Cell::new(0);
        let fail_on_second = |_: &str| {
            calls.set(calls.get() + 1);
            if calls.get() == 2 {
                Err(AppError::new("keychain unavailable"))
            } else {
                Ok("KEYCHAIN_REF:00000000-0000-0000-0000-000000000001".into())
            }
        };
        assert!(secure_connection(&mut candidate, Some(&original), true, &fail_on_second).is_err());
        assert_eq!(original.password, "HEX:7465737470617373");
        assert_eq!(original.connection_string, "mongodb://user:secret@host/db");

        let store = |value: &str| Ok(format!("stored:{value}"));
        let mut migrated = original.clone();
        secure_connection(&mut migrated, Some(&original), true, &store).unwrap();
        assert_eq!(migrated.password, "stored:testpass");
        assert_eq!(
            migrated.connection_string,
            "stored:mongodb://user:secret@host/db"
        );
        assert_eq!(
            stage_secret_with("HEX:6162", None, false, &store).unwrap(),
            "stored:HEX:6162"
        );
    }

    #[test]
    fn unused_legacy_uri_is_preserved_and_reported_until_keychain_recovers() {
        let mut original = test_config();
        original.password.clear();
        original.connection_string = "postgres://user:secret@host/db".into();
        let mut candidate = original.clone();
        let deferred = secure_connection(&mut candidate, Some(&original), true, &|_| {
            Err(AppError::new("keychain unavailable"))
        })
        .unwrap();
        assert!(deferred);
        assert_eq!(candidate.connection_string, original.connection_string);
        let persisted = serde_json::to_string(&candidate).unwrap();
        mask_connection_secrets(&mut candidate);
        assert_eq!(candidate.connection_string, "KEYCHAIN_STORED");
        assert!(!serde_json::to_string(&candidate)
            .unwrap()
            .contains("secret"));
        assert!(persisted.contains("secret"));

        let mut retry = original.clone();
        let deferred = secure_connection(&mut retry, Some(&original), true, &|_| {
            Ok("KEYCHAIN_REF:00000000-0000-0000-0000-000000000001".into())
        })
        .unwrap();
        assert!(!deferred);
        assert!(crate::credentials::is_reference(&retry.connection_string));
        assert!(!serde_json::to_string(&retry).unwrap().contains("secret"));
    }

    #[test]
    fn unused_legacy_uri_can_be_preserved_while_saving_without_keychain() {
        for engine in ["postgres", "mysql"] {
            let mut previous = test_config();
            previous.db_type = engine.into();
            previous.password.clear();
            previous.connection_string = "postgres://user:secret@host/db".into();
            let mut edited = previous.clone();
            edited.connection_string = "KEYCHAIN_STORED".into();
            let deferred = secure_connection(&mut edited, Some(&previous), false, &|_| {
                Err(AppError::new("keychain unavailable"))
            })
            .unwrap();
            assert!(deferred);
            assert_eq!(edited.connection_string, previous.connection_string);
        }
    }

    #[test]
    fn newly_supplied_unused_uri_is_not_written_unencrypted() {
        let mut config = test_config();
        config.password.clear();
        config.connection_string = "postgres://user:secret@host/db".into();
        assert!(secure_connection(&mut config, None, false, &|_| {
            Err(AppError::new("keychain unavailable"))
        })
        .is_err());
    }

    #[test]
    fn invalid_unused_legacy_uri_is_preserved_and_reported() {
        let mut original = test_config();
        original.password.clear();
        original.connection_string = "HEX:invalid".into();
        let mut candidate = original.clone();
        let deferred = secure_connection(&mut candidate, Some(&original), true, &|_| {
            panic!("invalid legacy data must not reach the keychain")
        })
        .unwrap();
        assert!(deferred);
        assert_eq!(candidate.connection_string, "HEX:invalid");
    }

    #[tokio::test]
    async fn save_load_delete() {
        // Use a test-specific directory in the project
        let test_dir = std::env::current_dir()
            .unwrap()
            .join("target")
            .join("test-connections");
        let test_path = test_dir.to_str().unwrap().to_string();

        // Clean up before test
        let _ = fs::remove_file(test_dir.join("connections.json"));

        // Set the environment variable to use the test directory
        std::env::set_var("TOOLSQL_TEST_CONFIG_DIR", &test_path);

        // Save a connection
        let mut config = test_config();
        config.password.clear();
        let saved = save_connection(config.clone())
            .await
            .expect("save should succeed");
        assert_eq!(saved.id, "test-id-1");
        assert!(saved.password.is_empty());

        // Load saved connections - should have the one we saved
        let loaded = load_saved_connections().await.expect("load should succeed");
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "test-id-1");
        assert_eq!(loaded[0].name, "Test Connection");
        assert!(loaded[0].password.is_empty());
        save_connection(loaded[0].clone())
            .await
            .expect("save masked config");

        // Save another connection
        let mut config2 = test_config2();
        config2.password.clear();
        save_connection(config2.clone())
            .await
            .expect("save should succeed");

        // Load again - should have two connections
        let loaded = load_saved_connections().await.expect("load should succeed");
        assert_eq!(loaded.len(), 2);

        // Delete one connection
        delete_saved_connection("test-id-1".into())
            .await
            .expect("delete should succeed");

        // Load again - should have one connection left
        let loaded = load_saved_connections().await.expect("load should succeed");
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "test-id-2");

        // Delete the other connection
        delete_saved_connection("test-id-2".into())
            .await
            .expect("delete should succeed");

        // Load again - should be empty
        let loaded = load_saved_connections().await.expect("load should succeed");
        assert_eq!(loaded.len(), 0);

        let mut legacy = test_config();
        legacy.password = "HEX:7465737470617373".into();
        fs::write(
            test_dir.join("connections.json"),
            serde_json::to_string(&vec![legacy]).unwrap(),
        )
        .unwrap();
        let guard = crate::credentials::lock_config().unwrap();
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let (result_tx, result_rx) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            started_tx.send(()).unwrap();
            result_tx
                .send(retrieve_secret("test-id-1", "KEYCHAIN_STORED"))
                .unwrap();
        });
        started_rx.recv().unwrap();
        assert!(result_rx
            .recv_timeout(std::time::Duration::from_millis(50))
            .is_err());
        drop(guard);
        assert_eq!(result_rx.recv().unwrap().unwrap(), "testpass");
        reader.join().unwrap();

        // Clean up
        let _ = fs::remove_file(test_dir.join("connections.json"));
        std::env::remove_var("TOOLSQL_TEST_CONFIG_DIR");
    }

    #[test]
    fn test_legacy_connection_deserialization() {
        let legacy_json = r#"[
            {
                "id": "legacy-id",
                "name": "Legacy DB",
                "db_type": "postgres",
                "host": "localhost",
                "port": 5432,
                "database": "mydb",
                "username": "postgres",
                "password": "secret"
            }
        ]"#;

        let parsed: Result<Vec<ConnectionConfig>, _> = serde_json::from_str(legacy_json);
        assert!(
            parsed.is_ok(),
            "Legacy payload without new fields must parse successfully"
        );
        let list = parsed.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "legacy-id");
        assert!(list[0].ssh_tunnel.is_none());
        assert!(list[0].ssl.is_none());
        assert!(list[0].advanced.is_none());
        assert!(list[0].schema_filter.is_none());
    }

    #[test]
    fn test_rewrite_uri_host_port_for_ssh_tunnel() {
        assert_eq!(
            rewrite_uri_host_port(
                "mongodb://user:pass@mongo.internal:27017/mydb?authSource=admin",
                "127.0.0.1",
                54321
            ),
            "mongodb://user:pass@127.0.0.1:54321/mydb?authSource=admin"
        );
        assert_eq!(
            rewrite_uri_host_port("mongodb://mongo.internal/mydb", "127.0.0.1", 54321),
            "mongodb://127.0.0.1:54321/mydb"
        );
        assert_eq!(
            rewrite_uri_host_port("redis://:secret@redis.internal:6379/0", "127.0.0.1", 55000),
            "redis://:secret@127.0.0.1:55000/0"
        );
        assert_eq!(
            rewrite_uri_host_port("redis://redis.internal:6379", "127.0.0.1", 55000),
            "redis://127.0.0.1:55000"
        );
        assert_eq!(
            extract_uri_host_port("mongodb://[2001:db8::1]:27017/mydb", 27017),
            Some(("2001:db8::1".to_string(), 27017))
        );
        assert_eq!(
            extract_uri_host_port("redis://[::1]/0", 6379),
            Some(("::1".to_string(), 6379))
        );
    }
}
