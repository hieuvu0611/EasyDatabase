use hmac::{Hmac, Mac};
use russh::keys::ssh_key::known_hosts::{HostPatterns, KnownHosts};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::watch;

use crate::error::AppError;
use crate::model::SshTunnelConfig;

#[derive(Debug)]
struct SshClientError(String);

impl std::fmt::Display for SshClientError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl From<russh::Error> for SshClientError {
    fn from(error: russh::Error) -> Self {
        Self(error.to_string())
    }
}

fn matches_pattern(pattern: &str, hostname: &str) -> bool {
    let pattern = pattern.as_bytes();
    let hostname = hostname.as_bytes();
    let (mut p, mut h, mut star, mut retry) = (0, 0, None, 0);
    while h < hostname.len() {
        if p < pattern.len()
            && (pattern[p] == b'?' || pattern[p].eq_ignore_ascii_case(&hostname[h]))
        {
            p += 1;
            h += 1;
        } else if p < pattern.len() && pattern[p] == b'*' {
            star = Some(p);
            p += 1;
            retry = h;
        } else if let Some(star_pos) = star {
            retry += 1;
            h = retry;
            p = star_pos + 1;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == b'*' {
        p += 1;
    }
    p == pattern.len()
}

fn matches_host(patterns: &HostPatterns, host: &str) -> bool {
    match patterns {
        HostPatterns::Patterns(patterns) => {
            let mut matched = false;
            for pattern in patterns {
                if let Some(negative) = pattern.strip_prefix('!') {
                    if matches_pattern(negative, host) {
                        return false;
                    }
                } else if matches_pattern(pattern, host) {
                    matched = true;
                }
            }
            matched
        }
        HostPatterns::HashedName { salt, hash } => {
            let Ok(mut mac) = Hmac::<sha1::Sha1>::new_from_slice(salt) else {
                return false;
            };
            mac.update(host.as_bytes());
            mac.verify_slice(hash).is_ok()
        }
    }
}

fn normalize_known_hosts_line(line: &str) -> String {
    let mut remaining = line.trim_start();
    if remaining.starts_with('#') {
        return remaining.to_owned();
    }
    let mut normalized = String::new();
    for _ in 0..3 {
        let Some(separator) = remaining.find([' ', '\t']) else {
            normalized.push_str(remaining);
            return normalized;
        };
        normalized.push_str(&remaining[..separator]);
        normalized.push(' ');
        remaining = remaining[separator..].trim_start_matches([' ', '\t']);
    }
    normalized.push_str(remaining);
    normalized
}

fn verify_host_key(
    host: &str,
    port: u16,
    key: &russh::keys::PublicKeyOrCertificate,
    known_hosts: &Path,
) -> Result<(), SshClientError> {
    let contents = std::fs::read_to_string(known_hosts).map_err(|e| {
        SshClientError(format!(
            "Cannot read SSH known_hosts {}: {e}",
            known_hosts.display()
        ))
    })?;
    if contents
        .lines()
        .any(|line| line.trim_start().starts_with('@'))
    {
        return Err(SshClientError(
            "SSH known_hosts contains unsupported marked entries; cannot safely verify host key"
                .into(),
        ));
    }
    let russh::keys::PublicKeyOrCertificate::PublicKey { key, .. } = key else {
        return Err(SshClientError(
            "SSH host certificates are not supported for host key verification".into(),
        ));
    };
    let host_pattern = if port == 22 {
        host.to_owned()
    } else {
        format!("[{host}]:{port}")
    };
    let mut trusted = false;
    let mut known_algorithm = false;
    let normalized = contents
        .lines()
        .map(normalize_known_hosts_line)
        .collect::<Vec<_>>()
        .join("\n");
    for entry in KnownHosts::new(&normalized) {
        let entry = entry.map_err(|e| {
            SshClientError(format!(
                "Cannot parse SSH known_hosts {}: {e}",
                known_hosts.display()
            ))
        })?;
        if matches_host(entry.host_patterns(), &host_pattern) {
            if entry.public_key().key_data() == key.key_data() {
                trusted = true;
            }
            if entry.public_key().algorithm() == key.algorithm() {
                known_algorithm = true;
            }
        }
    }
    if trusted {
        return Ok(());
    }
    if known_algorithm {
        return Err(SshClientError(format!(
            "SSH host key changed for {host}:{port}; verify the server and {}",
            known_hosts.display()
        )));
    }
    Err(SshClientError(format!(
        "SSH host key for {host}:{port} is not trusted; verify and add it to {}",
        known_hosts.display()
    )))
}

struct ClientHandler {
    host: String,
    port: u16,
    known_hosts: PathBuf,
}

impl russh::client::Handler for ClientHandler {
    type Error = SshClientError;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        verify_host_key(&self.host, self.port, server_public_key, &self.known_hosts)?;
        Ok(true)
    }
}

pub struct SshTunnelHandle {
    pub local_port: u16,
    shutdown_tx: Option<watch::Sender<bool>>,
}

impl SshTunnelHandle {
    pub fn stop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
    }
}

impl Drop for SshTunnelHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

pub async fn start_ssh_tunnel(
    config: &SshTunnelConfig,
    db_host: &str,
    db_port: u16,
) -> Result<SshTunnelHandle, AppError> {
    let client_config = Arc::new(russh::client::Config::default());
    let ssh_addr = (config.host.as_str(), config.port);

    // 1. Connect with 15s timeout to prevent hanging worker threads
    let known_hosts = dirs::home_dir()
        .ok_or_else(|| AppError::new("Cannot locate home directory for SSH known_hosts"))?
        .join(".ssh")
        .join("known_hosts");
    let handler = ClientHandler {
        host: config.host.clone(),
        port: config.port,
        known_hosts,
    };
    let connect_future = russh::client::connect(client_config, ssh_addr, handler);
    let mut handle = tokio::time::timeout(Duration::from_secs(15), connect_future)
        .await
        .map_err(|_| {
            AppError::new(format!(
                "Connection to SSH host {}:{} timed out after 15s",
                config.host, config.port
            ))
        })?
        .map_err(|e| {
            AppError::new(format!(
                "Failed to connect to SSH host {}:{}: {}",
                config.host, config.port, e
            ))
        })?;

    // 2. Authenticate
    match config.auth_method.as_str() {
        "password" => {
            let pwd = config.password.as_deref().unwrap_or("");
            let auth_res = handle
                .authenticate_password(&config.username, pwd)
                .await
                .map_err(|e| {
                    AppError::new(format!(
                        "SSH password auth error for {}: {}",
                        config.username, e
                    ))
                })?;
            if !auth_res.success() {
                return Err(AppError::new(format!(
                    "SSH password authentication failed for {}",
                    config.username
                )));
            }
        }
        "key_file" => {
            let key_path_str = config.key_file_path.as_deref().ok_or_else(|| {
                AppError::new("Private key file path is required for key_file auth method")
            })?;
            let key = russh::keys::load_secret_key(
                Path::new(key_path_str),
                config.key_passphrase.as_deref(),
            )
            .map_err(|e| AppError::new(format!("Failed to load SSH private key: {}", e)))?;

            let key_with_alg = russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key), None);
            let auth_res = handle
                .authenticate_publickey(&config.username, key_with_alg)
                .await
                .map_err(|e| {
                    AppError::new(format!(
                        "SSH private key auth error for {}: {}",
                        config.username, e
                    ))
                })?;
            if !auth_res.success() {
                return Err(AppError::new(format!(
                    "SSH private key authentication failed for {}",
                    config.username
                )));
            }
        }
        "agent" => {
            #[cfg(unix)]
            {
                let mut agent = russh::keys::agent::client::AgentClient::connect_env()
                    .await
                    .map_err(|e| AppError::new(format!("SSH agent connection failed: {}", e)))?;
                let identities = agent
                    .request_identities()
                    .await
                    .map_err(|e| AppError::new(format!("Failed to query SSH agent: {}", e)))?;
                let mut authenticated = false;
                for identity in identities {
                    let pubkey = identity.public_key().into_owned();
                    let auth_res = handle
                        .authenticate_publickey_with(&config.username, pubkey, None, &mut agent)
                        .await
                        .map_err(|e| AppError::new(format!("SSH agent auth error: {}", e)))?;
                    if auth_res.success() {
                        authenticated = true;
                        break;
                    }
                }
                if !authenticated {
                    return Err(AppError::new(
                        "SSH agent authentication failed: no accepted keys found",
                    ));
                }
            }
            #[cfg(not(unix))]
            {
                return Err(AppError::new(
                    "SSH agent authentication is not supported on this platform; use private key or password authentication",
                ));
            }
        }
        _ => {
            return Err(AppError::new(format!(
                "Unsupported SSH auth method: {}",
                config.auth_method
            )));
        }
    }

    // 3. Bind a random local port on 127.0.0.1
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| AppError::new(format!("Failed to bind local port for SSH tunnel: {}", e)))?;
    let local_port = listener
        .local_addr()
        .map_err(|e| AppError::new(format!("Failed to get local port address: {}", e)))?
        .port();

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let db_host_owned = db_host.to_string();
    let handle = Arc::new(handle);

    // 4. Spawn background bridge listener task (fully asynchronous, no polling sleeps)
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    break;
                }
                accept_res = listener.accept() => {
                    let (mut local_stream, _) = match accept_res {
                        Ok(conn) => conn,
                        Err(_) => break,
                    };

                    let handle_clone = handle.clone();
                    let target_host = db_host_owned.clone();
                    let mut conn_shutdown_rx = shutdown_rx.clone();

                    tokio::spawn(async move {
                        if *conn_shutdown_rx.borrow() {
                            return;
                        }
                        match handle_clone
                            .channel_open_direct_tcpip(
                                &target_host,
                                db_port as u32,
                                "127.0.0.1",
                                local_port as u32,
                            )
                            .await
                        {
                            Ok(channel) => {
                                let mut channel_stream = channel.into_stream();
                                tokio::select! {
                                    _ = tokio::io::copy_bidirectional(
                                        &mut local_stream,
                                        &mut channel_stream,
                                    ) => {}
                                    _ = conn_shutdown_rx.changed() => {}
                                }
                            }
                            Err(e) => {
                                eprintln!("Failed to open SSH direct-tcpip channel: {}", e);
                            }
                        }
                    });
                }
            }
        }
    });

    Ok(SshTunnelHandle {
        local_port,
        shutdown_tx: Some(shutdown_tx),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires an isolated SSH server and known_hosts fixture"]
    async fn ssh_handshake_checks_known_host_before_authentication(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let port: u16 = std::env::var("REVIEW_SSH_PORT")?.parse()?;
        let known_hosts = PathBuf::from(std::env::var("REVIEW_SSH_KNOWN_HOSTS")?);
        let unknown_hosts =
            std::env::temp_dir().join(format!("review-ssh-empty-{}", uuid::Uuid::new_v4()));
        std::fs::write(&unknown_hosts, "")?;
        let handler = ClientHandler {
            host: "127.0.0.1".into(),
            port,
            known_hosts: unknown_hosts.clone(),
        };
        let denied = russh::client::connect(
            Arc::new(russh::client::Config::default()),
            ("127.0.0.1", port),
            handler,
        )
        .await;
        assert!(denied.is_err(), "unknown host must be rejected");
        std::fs::remove_file(unknown_hosts)?;

        let handler = ClientHandler {
            host: "127.0.0.1".into(),
            port,
            known_hosts,
        };
        let mut client = russh::client::connect(
            Arc::new(russh::client::Config::default()),
            ("127.0.0.1", port),
            handler,
        )
        .await
        .map_err(|e| std::io::Error::other(e.to_string()))?;
        let result = client
            .authenticate_password("reviewtest", "reviewtest")
            .await
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        assert!(result.success(), "known host must permit authentication");
        Ok(())
    }

    #[test]
    fn validates_known_unknown_and_changed_host_keys() -> Result<(), Box<dyn std::error::Error>> {
        assert_eq!(
            normalize_known_hosts_line("host\tssh-ed25519\tkey\tcomment\ttext"),
            "host ssh-ed25519 key comment\ttext"
        );
        let path =
            std::env::temp_dir().join(format!("easydatabase-known-hosts-{}", uuid::Uuid::new_v4()));
        let key_a = "AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ";
        let key_b = "AAAAC3NzaC1lZDI1NTE5AAAAIA6rWI3G1sz07DnfFlrouTcysQlj2P+jpNSOEWD9OJ3X";
        std::fs::write(&path, format!("[localhost]:2222 ssh-ed25519 {key_a}\n"))?;
        let known =
            russh::keys::PublicKeyOrCertificate::from(russh::keys::parse_public_key_base64(key_a)?);
        std::fs::write(
            &path,
            format!("  \n  # indented comment\n\t[localhost]:2222 ssh-ed25519 {key_a}\n"),
        )?;
        assert!(verify_host_key("localhost", 2222, &known, &path).is_ok());
        std::fs::write(&path, format!("unrelated\tssh-ed25519\t{key_b}\tcomment\n[localhost]:2222\tssh-ed25519\t{key_a}\tcomment\n"))?;
        assert!(verify_host_key("localhost", 2222, &known, &path).is_ok());
        let changed =
            russh::keys::PublicKeyOrCertificate::from(russh::keys::parse_public_key_base64(key_b)?);
        assert!(verify_host_key("localhost", 2222, &known, &path).is_ok());
        assert!(verify_host_key("localhost", 22, &known, &path).is_err());
        assert!(verify_host_key("localhost", 2222, &changed, &path).is_err());
        std::fs::write(&path, format!("[localhost]:2222 ssh-ed25519 {key_b}\n[localhost]:2222 ssh-ed25519 {key_a} comment\n"))?;
        assert!(verify_host_key("localhost", 2222, &known, &path).is_ok());
        std::fs::write(
            &path,
            format!("*.example.com,!blocked.example.com ssh-ed25519 {key_a}\n"),
        )?;
        assert!(verify_host_key("db.example.com", 22, &known, &path).is_ok());
        assert!(verify_host_key("blocked.example.com", 22, &known, &path).is_err());
        std::fs::write(&path, "|1|O33ESRMWPVkMYIwJ1Uw+n877jTo=|nuuC5vEqXlEZ/8BXQR7m619W6Ak= ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILIG2T/B0l0gaqj3puu510tu9N1OkQ4znY3LYuEm5zCF\n")?;
        let hashed =
            russh::keys::PublicKeyOrCertificate::from(russh::keys::parse_public_key_base64(
                "AAAAC3NzaC1lZDI1NTE5AAAAILIG2T/B0l0gaqj3puu510tu9N1OkQ4znY3LYuEm5zCF",
            )?);
        assert!(verify_host_key("example.com", 22, &hashed, &path).is_ok());
        assert!(verify_host_key("other.example.com", 22, &hashed, &path).is_err());
        std::fs::write(&path, format!("@revoked [localhost]:2222 ssh-ed25519 {key_a}\n[localhost]:2222 ssh-ed25519 {key_a}\n"))?;
        assert!(verify_host_key("localhost", 2222, &known, &path).is_err());
        std::fs::remove_file(path)?;
        Ok(())
    }
}
