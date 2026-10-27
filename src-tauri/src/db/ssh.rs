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
    match russh::keys::check_known_hosts_path(host, port, key, known_hosts) {
        Ok(true) => Ok(()),
        Ok(false) => Err(SshClientError(format!(
            "SSH host key for {host}:{port} is not trusted; verify and add it to {}",
            known_hosts.display()
        ))),
        Err(e) => Err(SshClientError(format!(
            "SSH host key verification failed for {host}:{port}: {e}"
        ))),
    }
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
        let path =
            std::env::temp_dir().join(format!("easydatabase-known-hosts-{}", uuid::Uuid::new_v4()));
        let key_a = "AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ";
        let key_b = "AAAAC3NzaC1lZDI1NTE5AAAAIA6rWI3G1sz07DnfFlrouTcysQlj2P+jpNSOEWD9OJ3X";
        std::fs::write(&path, format!("[localhost]:2222 ssh-ed25519 {key_a}\n"))?;
        let known =
            russh::keys::PublicKeyOrCertificate::from(russh::keys::parse_public_key_base64(key_a)?);
        let changed =
            russh::keys::PublicKeyOrCertificate::from(russh::keys::parse_public_key_base64(key_b)?);
        assert!(verify_host_key("localhost", 2222, &known, &path).is_ok());
        assert!(verify_host_key("localhost", 22, &known, &path).is_err());
        assert!(verify_host_key("localhost", 2222, &changed, &path).is_err());
        std::fs::write(&path, format!("@revoked [localhost]:2222 ssh-ed25519 {key_a}\n[localhost]:2222 ssh-ed25519 {key_a}\n"))?;
        assert!(verify_host_key("localhost", 2222, &known, &path).is_err());
        std::fs::remove_file(path)?;
        Ok(())
    }
}
