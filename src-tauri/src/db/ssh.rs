use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::watch;

use crate::error::AppError;
use crate::model::SshTunnelConfig;

struct ClientHandler;

impl russh::client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        // Desktop database client accepting SSH host keys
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
    let connect_future = russh::client::connect(client_config, ssh_addr, ClientHandler);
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
