use std::fs;
use std::path::PathBuf;
use tauri::State;

use crate::{
    drivers,
    error::AppError,
    model::{ConnectionConfig, ConnectionMeta},
    state::{AppState, ConnectionHandle},
};

fn get_password(id: &str) -> Option<String> {
    let entry = keyring::Entry::new("easydatabase", id).ok()?;
    entry.get_password().ok()
}

fn delete_password(id: &str) {
    if let Ok(entry) = keyring::Entry::new("easydatabase", id) {
        let _ = entry.delete_credential();
    }
}

fn hex_decode(s: &str) -> Option<String> {
    if s.len() % 2 != 0 {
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

fn hex_encode(s: &str) -> String {
    s.as_bytes().iter().map(|b| format!("{:02x}", b)).collect()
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

fn retrieve_secret(key_id: &str, incoming: &str, use_keyring: bool) -> String {
    let (conn_id, key_suffix) = match key_id.split_once(':') {
        Some((id, suffix)) => (id, suffix),
        None => (key_id, "password"),
    };

    if incoming == "KEYCHAIN_STORED" {
        if use_keyring {
            if let Some(pwd) = get_password(key_id) {
                return pwd;
            }
            if key_suffix == "ssh_key_passphrase" {
                if let Some(pwd) = get_password(&format!("{conn_id}:ssh_passphrase")) {
                    return pwd;
                }
            } else if key_suffix == "ssh_passphrase" {
                if let Some(pwd) = get_password(&format!("{conn_id}:ssh_key_passphrase")) {
                    return pwd;
                }
            }
        }
        if let Ok(path) = config_path() {
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(configs) = serde_json::from_str::<Vec<ConnectionConfig>>(&raw) {
                    if let Some(saved) = configs.iter().find(|c| c.id == conn_id) {
                        let stored = match key_suffix {
                            "password" => Some(saved.password.clone()),
                            "ssh_password" => {
                                saved.ssh_tunnel.as_ref().and_then(|s| s.password.clone())
                            }
                            "ssh_passphrase" | "ssh_key_passphrase" => saved
                                .ssh_tunnel
                                .as_ref()
                                .and_then(|s| s.key_passphrase.clone()),
                            _ => None,
                        };
                        if let Some(val) = stored {
                            if let Some(hex) = val.strip_prefix("HEX:") {
                                if let Some(decoded) = hex_decode(hex) {
                                    return decoded;
                                }
                            } else if !val.is_empty() && val != "KEYCHAIN_STORED" {
                                return val;
                            }
                        }
                    }
                }
            }
        }
        incoming.to_string()
    } else if let Some(hex) = incoming.strip_prefix("HEX:") {
        if let Some(decoded) = hex_decode(hex) {
            decoded
        } else {
            incoming.to_string()
        }
    } else {
        incoming.to_string()
    }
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

fn retrieve_password(id: &str, incoming_password: &str, use_keyring: bool) -> String {
    retrieve_secret(id, incoming_password, use_keyring)
}

// --- Persist commands ---

#[tauri::command]
pub async fn save_connection(mut config: ConnectionConfig) -> Result<ConnectionConfig, AppError> {
    let path = config_path()?;
    let mut configs: Vec<ConnectionConfig> = if path.exists() {
        let raw = fs::read_to_string(&path).map_err(|e| AppError::new(e.to_string()))?;
        serde_json::from_str(&raw)
            .map_err(|e| AppError::new(format!("Failed to parse connections.json: {}", e)))?
    } else {
        vec![]
    };

    let settings = crate::commands::settings::load_settings_internal()
        .await
        .unwrap_or_default();
    let use_keyring = settings.security.use_keyring;

    let mut prev_was_keychain = false;
    if let Some(existing) = configs.iter().find(|c| c.id == config.id) {
        if existing.password == "KEYCHAIN_STORED" {
            prev_was_keychain = true;
        }
    }

    // Save password to keyring if provided
    let raw_pwd = config.password.clone();
    if !raw_pwd.is_empty() && raw_pwd != "KEYCHAIN_STORED" {
        let plain_pwd = raw_pwd
            .strip_prefix("HEX:")
            .and_then(hex_decode)
            .unwrap_or_else(|| raw_pwd.clone());
        let mut saved_in_keyring = false;
        if use_keyring {
            if let Ok(entry) = keyring::Entry::new("easydatabase", &config.id) {
                if entry.set_password(&plain_pwd).is_ok() {
                    saved_in_keyring = true;
                }
            }
        }
        if saved_in_keyring {
            config.password = "KEYCHAIN_STORED".to_string();
        } else if !raw_pwd.starts_with("HEX:") {
            // Fallback to hex-encoding if keyring fails
            config.password = format!("HEX:{}", hex_encode(&raw_pwd));
        }
    } else if raw_pwd.is_empty() {
        if prev_was_keychain {
            delete_password(&config.id);
        }
    } else if raw_pwd == "KEYCHAIN_STORED" {
        // Keep the existing saved password from file if it is "KEYCHAIN_STORED"
        if let Some(existing) = configs.iter().find(|c| c.id == config.id) {
            config.password = existing.password.clone();
        }
    }

    // Protect SSH tunnel passwords if present
    if let Some(ref mut ssh) = config.ssh_tunnel {
        if let Some(pwd) = ssh.password.clone() {
            if !pwd.is_empty() && pwd != "KEYCHAIN_STORED" {
                let plain_pwd = pwd
                    .strip_prefix("HEX:")
                    .and_then(hex_decode)
                    .unwrap_or_else(|| pwd.clone());
                let key_name = format!("{}:ssh_password", config.id);
                let mut saved = false;
                if use_keyring {
                    if let Ok(entry) = keyring::Entry::new("easydatabase", &key_name) {
                        if entry.set_password(&plain_pwd).is_ok() {
                            saved = true;
                        }
                    }
                }
                if saved {
                    ssh.password = Some("KEYCHAIN_STORED".to_string());
                } else if !pwd.starts_with("HEX:") {
                    ssh.password = Some(format!("HEX:{}", hex_encode(&pwd)));
                }
            } else if pwd == "KEYCHAIN_STORED" {
                if let Some(existing) = configs.iter().find(|c| c.id == config.id) {
                    if let Some(ref ex_ssh) = existing.ssh_tunnel {
                        ssh.password = ex_ssh.password.clone();
                    }
                }
            }
        }
        if let Some(pass) = ssh.key_passphrase.clone() {
            if !pass.is_empty() && pass != "KEYCHAIN_STORED" {
                let plain_pass = pass
                    .strip_prefix("HEX:")
                    .and_then(hex_decode)
                    .unwrap_or_else(|| pass.clone());
                let key_name = format!("{}:ssh_key_passphrase", config.id);
                let mut saved = false;
                if use_keyring {
                    if let Ok(entry) = keyring::Entry::new("easydatabase", &key_name) {
                        if entry.set_password(&plain_pass).is_ok() {
                            saved = true;
                        }
                    }
                }
                if saved {
                    ssh.key_passphrase = Some("KEYCHAIN_STORED".to_string());
                } else if !pass.starts_with("HEX:") {
                    ssh.key_passphrase = Some(format!("HEX:{}", hex_encode(&pass)));
                }
            } else if pass == "KEYCHAIN_STORED" {
                if let Some(existing) = configs.iter().find(|c| c.id == config.id) {
                    if let Some(ref ex_ssh) = existing.ssh_tunnel {
                        ssh.key_passphrase = ex_ssh.key_passphrase.clone();
                    }
                }
            }
        }
    }

    // Upsert by id
    if let Some(existing) = configs.iter_mut().find(|c| c.id == config.id) {
        *existing = config.clone();
    } else {
        configs.push(config.clone());
    }

    let json = serde_json::to_string_pretty(&configs).map_err(|e| AppError::new(e.to_string()))?;
    fs::write(&path, json).map_err(|e| AppError::new(e.to_string()))?;

    // Return the config with password and SSH secrets masked or decoded depending on use_keyring setting
    if use_keyring {
        if !config.password.is_empty() {
            config.password = "KEYCHAIN_STORED".to_string();
        }
        if let Some(ref mut ssh) = config.ssh_tunnel {
            if let Some(ref pwd) = ssh.password {
                if !pwd.is_empty() {
                    ssh.password = Some("KEYCHAIN_STORED".to_string());
                }
            }
            if let Some(ref pass) = ssh.key_passphrase {
                if !pass.is_empty() {
                    ssh.key_passphrase = Some("KEYCHAIN_STORED".to_string());
                }
            }
        }
    } else {
        if let Some(stripped) = config.password.strip_prefix("HEX:") {
            if let Some(decoded) = hex_decode(stripped) {
                config.password = decoded;
            }
        }
        if let Some(ref mut ssh) = config.ssh_tunnel {
            if let Some(ref pwd) = ssh.password {
                if let Some(stripped) = pwd.strip_prefix("HEX:") {
                    ssh.password = hex_decode(stripped);
                }
            }
            if let Some(ref pass) = ssh.key_passphrase {
                if let Some(stripped) = pass.strip_prefix("HEX:") {
                    ssh.key_passphrase = hex_decode(stripped);
                }
            }
        }
    }
    Ok(config)
}

#[tauri::command]
pub async fn load_saved_connections() -> Result<Vec<ConnectionConfig>, AppError> {
    let path = config_path()?;
    if !path.exists() {
        return Ok(vec![]);
    }
    let raw = fs::read_to_string(&path).map_err(|e| AppError::new(e.to_string()))?;
    let mut configs: Vec<ConnectionConfig> =
        serde_json::from_str(&raw).map_err(|e| AppError::new(e.to_string()))?;

    let settings = crate::commands::settings::load_settings_internal()
        .await
        .unwrap_or_default();
    let use_keyring = settings.security.use_keyring;

    let mut migrated = false;
    for config in &mut configs {
        if let Some(stripped) = config.password.strip_prefix("HEX:") {
            if let Some(decoded) = hex_decode(stripped) {
                if !decoded.is_empty() {
                    let mut saved_in_keyring = false;
                    if use_keyring {
                        if let Ok(entry) = keyring::Entry::new("easydatabase", &config.id) {
                            if entry.set_password(&decoded).is_ok() {
                                saved_in_keyring = true;
                            }
                        }
                    }
                    if saved_in_keyring {
                        config.password = "KEYCHAIN_STORED".to_string();
                        migrated = true;
                    }
                } else {
                    config.password = String::new();
                    migrated = true;
                }
            }
        }

        if let Some(ref mut ssh) = config.ssh_tunnel {
            if let Some(pwd) = ssh.password.clone() {
                if let Some(hex) = pwd.strip_prefix("HEX:") {
                    if let Some(decoded) = hex_decode(hex) {
                        if !decoded.is_empty() {
                            let mut saved_in_keyring = false;
                            if use_keyring {
                                let key_name = format!("{}:ssh_password", config.id);
                                if let Ok(entry) = keyring::Entry::new("easydatabase", &key_name) {
                                    if entry.set_password(&decoded).is_ok() {
                                        saved_in_keyring = true;
                                    }
                                }
                            }
                            if saved_in_keyring {
                                ssh.password = Some("KEYCHAIN_STORED".to_string());
                                migrated = true;
                            }
                        } else {
                            ssh.password = None;
                            migrated = true;
                        }
                    }
                }
            }
            if let Some(pass) = ssh.key_passphrase.clone() {
                if let Some(hex) = pass.strip_prefix("HEX:") {
                    if let Some(decoded) = hex_decode(hex) {
                        if !decoded.is_empty() {
                            let mut saved_in_keyring = false;
                            if use_keyring {
                                let key_name = format!("{}:ssh_key_passphrase", config.id);
                                if let Ok(entry) = keyring::Entry::new("easydatabase", &key_name) {
                                    if entry.set_password(&decoded).is_ok() {
                                        saved_in_keyring = true;
                                    }
                                }
                                let alias_key = format!("{}:ssh_passphrase", config.id);
                                if let Ok(entry) = keyring::Entry::new("easydatabase", &alias_key) {
                                    let _ = entry.set_password(&decoded);
                                }
                            }
                            if saved_in_keyring {
                                ssh.key_passphrase = Some("KEYCHAIN_STORED".to_string());
                                migrated = true;
                            }
                        } else {
                            ssh.key_passphrase = None;
                            migrated = true;
                        }
                    }
                }
            }
        }
    }

    if migrated {
        let json =
            serde_json::to_string_pretty(&configs).map_err(|e| AppError::new(e.to_string()))?;
        fs::write(&path, json).map_err(|e| AppError::new(e.to_string()))?;
    }

    // Mask passwords for frontend response only if use_keyring is true
    for config in &mut configs {
        if use_keyring {
            if !config.password.is_empty() {
                config.password = "KEYCHAIN_STORED".to_string();
            }
            if let Some(ref mut ssh) = config.ssh_tunnel {
                if let Some(ref pwd) = ssh.password {
                    if !pwd.is_empty() {
                        ssh.password = Some("KEYCHAIN_STORED".to_string());
                    }
                }
                if let Some(ref pass) = ssh.key_passphrase {
                    if !pass.is_empty() {
                        ssh.key_passphrase = Some("KEYCHAIN_STORED".to_string());
                    }
                }
            }
        } else {
            if let Some(stripped) = config.password.strip_prefix("HEX:") {
                if let Some(decoded) = hex_decode(stripped) {
                    config.password = decoded;
                }
            }
            if let Some(ref mut ssh) = config.ssh_tunnel {
                if let Some(ref pwd) = ssh.password {
                    if let Some(stripped) = pwd.strip_prefix("HEX:") {
                        ssh.password = hex_decode(stripped);
                    }
                }
                if let Some(ref pass) = ssh.key_passphrase {
                    if let Some(stripped) = pass.strip_prefix("HEX:") {
                        ssh.key_passphrase = hex_decode(stripped);
                    }
                }
            }
        }
    }

    Ok(configs)
}

#[tauri::command]
pub async fn delete_saved_connection(id: String) -> Result<(), AppError> {
    let path = config_path()?;
    if !path.exists() {
        return Ok(());
    }
    let raw = fs::read_to_string(&path).map_err(|e| AppError::new(e.to_string()))?;
    let mut configs: Vec<ConnectionConfig> =
        serde_json::from_str(&raw).map_err(|e| AppError::new(e.to_string()))?;

    if let Some(existing) = configs.iter().find(|c| c.id == id) {
        if existing.password == "KEYCHAIN_STORED" {
            delete_password(&id);
        }
        delete_password(&format!("{}:ssh_password", id));
        delete_password(&format!("{}:ssh_key_passphrase", id));
    }

    configs.retain(|c| c.id != id);
    let json = serde_json::to_string_pretty(&configs).map_err(|e| AppError::new(e.to_string()))?;
    fs::write(&path, json).map_err(|e| AppError::new(e.to_string()))
}

// --- Session commands ---

pub async fn connect_internal(
    mut config: ConnectionConfig,
    state: &AppState,
) -> Result<ConnectionMeta, AppError> {
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .unwrap_or_default();
    config.password =
        retrieve_password(&config.id, &config.password, settings.security.use_keyring);

    let mut ssh_handle = None;
    let mut target_config = config.clone();

    if let Some(ref mut ssh_config) = target_config.ssh_tunnel {
        if let Some(ref pwd) = ssh_config.password {
            ssh_config.password = Some(retrieve_secret(
                &format!("{}:ssh_password", config.id),
                pwd,
                settings.security.use_keyring,
            ));
        }
        if let Some(ref pass) = ssh_config.key_passphrase {
            ssh_config.key_passphrase = Some(retrieve_secret(
                &format!("{}:ssh_key_passphrase", config.id),
                pass,
                settings.security.use_keyring,
            ));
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
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .unwrap_or_default();
    config.password =
        retrieve_password(&config.id, &config.password, settings.security.use_keyring);

    let mut _ssh_handle = None;
    let mut target_config = config.clone();

    if let Some(ref mut ssh_config) = target_config.ssh_tunnel {
        if let Some(ref pwd) = ssh_config.password {
            ssh_config.password = Some(retrieve_secret(
                &format!("{}:ssh_password", config.id),
                pwd,
                settings.security.use_keyring,
            ));
        }
        if let Some(ref pass) = ssh_config.key_passphrase {
            ssh_config.key_passphrase = Some(retrieve_secret(
                &format!("{}:ssh_key_passphrase", config.id),
                pass,
                settings.security.use_keyring,
            ));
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
        let config = test_config();
        let saved = save_connection(config.clone())
            .await
            .expect("save should succeed");
        assert_eq!(saved.id, "test-id-1");

        // Load saved connections - should have the one we saved
        let loaded = load_saved_connections().await.expect("load should succeed");
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "test-id-1");
        assert_eq!(loaded[0].name, "Test Connection");

        // Save another connection
        let config2 = test_config2();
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
