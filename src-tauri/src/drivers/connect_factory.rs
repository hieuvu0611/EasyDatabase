use super::*;

pub(super) fn percent_encode(s: &str) -> String {
    let mut encoded = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(b as char);
            }
            _ => {
                encoded.push_str(&format!("%{:02X}", b));
            }
        }
    }
    encoded
}

pub(super) fn append_query_param(url: &str, key: &str, value: &str) -> String {
    let separator = if url.contains('?') { "&" } else { "?" };
    format!("{}{}{}={}", url, separator, key, percent_encode(value))
}

/// This build's Redis client has no TLS support, so a connection that asks for TLS must fail
/// instead of silently falling back to plaintext `redis://`.
pub(super) fn ensure_redis_tls_supported(config: &ConnectionConfig) -> Result<(), AppError> {
    let wants_tls = config.ssl.as_ref().is_some_and(|ssl| ssl.enabled)
        || config
            .connection_string
            .get(..9)
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("rediss://"));
    if wants_tls {
        return Err(AppError::new(
            "TLS (rediss://) is not supported for Redis connections yet",
        ));
    }
    Ok(())
}

/// Whether connection setup consumes the configured URI instead of only its fields.
pub(crate) fn uses_connection_string(engine: &str) -> bool {
    !matches!(engine, "postgres" | "mysql")
}

/// The ONLY place that matches on engine type.
pub async fn connect(config: &ConnectionConfig) -> Result<Arc<dyn Driver>, AppError> {
    match config.db_type.as_str() {
        "postgres" => {
            let mut url = format!(
                "postgres://{}:{}@{}:{}/{}",
                percent_encode(&config.username),
                percent_encode(&config.password),
                config.host,
                config.port,
                config.database
            );

            let mut query_params = Vec::new();
            if let Some(ref ssl) = config.ssl {
                if ssl.enabled {
                    let pg_ssl_mode = match ssl.mode.as_str() {
                        "disable" => "disable",
                        "prefer" => "prefer",
                        "require" => "require",
                        "verify-ca" => "verify-ca",
                        "verify-full" => "verify-full",
                        other => {
                            return Err(AppError::new(format!(
                                "Unsupported SSL mode for PostgreSQL: {other}"
                            )))
                        }
                    };
                    query_params.push(format!("sslmode={}", pg_ssl_mode));
                    if let Some(ref ca) = ssl.ca_cert_path {
                        if !ca.is_empty() {
                            query_params.push(format!("sslrootcert={}", percent_encode(ca)));
                        }
                    }
                    if let Some(ref cert) = ssl.client_cert_path {
                        if !cert.is_empty() {
                            query_params.push(format!("sslcert={}", percent_encode(cert)));
                        }
                    }
                    if let Some(ref key) = ssl.client_key_path {
                        if !key.is_empty() {
                            query_params.push(format!("sslkey={}", percent_encode(key)));
                        }
                    }
                } else {
                    query_params.push("sslmode=disable".to_string());
                }
            }

            if !query_params.is_empty() {
                url.push_str(&format!("?{}", query_params.join("&")));
            }

            let max_pool_size = config
                .advanced
                .as_ref()
                .and_then(|a| a.max_pool_size)
                .unwrap_or(10);
            let acquire_timeout = config
                .advanced
                .as_ref()
                .and_then(|a| a.connect_timeout_sec)
                .unwrap_or(5);
            let statement_timeout_ms = config
                .advanced
                .as_ref()
                .and_then(|a| a.query_timeout_sec)
                .map(|s| s * 1000)
                .or(Some(30_000));
            let pool =
                db::connect_postgres(&url, max_pool_size, acquire_timeout, statement_timeout_ms)
                    .await?;
            if let Some(ref adv) = config.advanced {
                if let Some(ref init_sql) = adv.init_sql {
                    if !init_sql.is_empty() {
                        sqlx::query(init_sql).execute(&pool).await.map_err(|e| {
                            AppError::new(format!("Failed to execute startup SQL: {}", e))
                        })?;
                    }
                }
            }

            Ok(Arc::new(postgres::PostgresDriver {
                pool,
                schema: std::sync::RwLock::new("public".to_string()),
                type_cache: std::sync::RwLock::new(std::collections::HashMap::new()),
            }))
        }
        "mysql" => {
            let mut url = format!(
                "mysql://{}:{}@{}:{}/{}",
                percent_encode(&config.username),
                percent_encode(&config.password),
                config.host,
                config.port,
                config.database
            );

            let mut query_params = Vec::new();
            if let Some(ref ssl) = config.ssl {
                if ssl.enabled {
                    let mysql_ssl_mode = match ssl.mode.as_str() {
                        "prefer" => "PREFERRED",
                        "require" => "REQUIRED",
                        "verify-ca" => "VERIFY_CA",
                        "verify-full" => "VERIFY_IDENTITY",
                        "disable" => "DISABLED",
                        other => {
                            return Err(AppError::new(format!(
                                "Unsupported SSL mode for MySQL: {other}"
                            )))
                        }
                    };
                    query_params.push(format!("ssl-mode={}", mysql_ssl_mode));
                    if let Some(ref ca) = ssl.ca_cert_path {
                        if !ca.is_empty() {
                            query_params.push(format!("ssl-ca={}", percent_encode(ca)));
                        }
                    }
                    if let Some(ref cert) = ssl.client_cert_path {
                        if !cert.is_empty() {
                            query_params.push(format!("ssl-cert={}", percent_encode(cert)));
                        }
                    }
                    if let Some(ref key) = ssl.client_key_path {
                        if !key.is_empty() {
                            query_params.push(format!("ssl-key={}", percent_encode(key)));
                        }
                    }
                } else {
                    query_params.push("ssl-mode=DISABLED".to_string());
                }
            }

            if !query_params.is_empty() {
                url.push_str(&format!("?{}", query_params.join("&")));
            }

            let max_pool_size = config
                .advanced
                .as_ref()
                .and_then(|a| a.max_pool_size)
                .unwrap_or(10);
            let acquire_timeout = config
                .advanced
                .as_ref()
                .and_then(|a| a.connect_timeout_sec)
                .unwrap_or(5);
            let statement_timeout_ms = config
                .advanced
                .as_ref()
                .and_then(|a| a.query_timeout_sec)
                .map(|s| s * 1000)
                .or(Some(30_000));
            let pool =
                db::connect_mysql(&url, max_pool_size, acquire_timeout, statement_timeout_ms)
                    .await?;
            if let Some(ref adv) = config.advanced {
                if let Some(ref init_sql) = adv.init_sql {
                    if !init_sql.is_empty() {
                        sqlx::query(init_sql).execute(&pool).await.map_err(|e| {
                            AppError::new(format!("Failed to execute startup SQL: {}", e))
                        })?;
                    }
                }
            }

            Ok(Arc::new(mysql::MysqlDriver::new(pool)))
        }
        "mongodb" => {
            if config.connection_string.is_empty() {
                return Err(AppError::new("MongoDB requires a connection string"));
            }
            let mut conn_str = config.connection_string.clone();
            if let Some(ref ssl) = config.ssl {
                if ssl.enabled {
                    conn_str = append_query_param(&conn_str, "tls", "true");
                    if ssl.skip_verify {
                        conn_str = append_query_param(&conn_str, "tlsInsecure", "true");
                    }
                    if let Some(ref ca) = ssl.ca_cert_path {
                        if !ca.is_empty() {
                            conn_str = append_query_param(&conn_str, "tlsCAFile", ca);
                        }
                    }
                    if let Some(ref cert) = ssl.client_cert_path {
                        if !cert.is_empty() {
                            conn_str = append_query_param(&conn_str, "tlsCertificateKeyFile", cert);
                        }
                    }
                }
            }

            let options = db::mongo_options(&conn_str).await?;
            let default_db = options.default_database.clone();
            let client = mongodb::Client::with_options(options.clone())?;
            // Explicit Database field wins; otherwise use the default database
            // from the connection string; only then fall back to Mongo's "test".
            let initial = if !config.database.is_empty() {
                config.database.clone()
            } else {
                default_db.unwrap_or_else(|| "test".to_string())
            };
            Ok(Arc::new(mongo::MongoDriver::with_cancellation_options(
                client, initial, options,
            )))
        }
        "redis" => {
            ensure_redis_tls_supported(config)?;
            let conn_url = if config.connection_string.is_empty()
                || (!config.connection_string.starts_with("redis://")
                    && !config.connection_string.starts_with("rediss://"))
            {
                if !config.password.is_empty() {
                    if !config.username.is_empty() {
                        format!(
                            "redis://{}:{}@{}:{}/",
                            percent_encode(&config.username),
                            percent_encode(&config.password),
                            config.host,
                            config.port
                        )
                    } else {
                        format!(
                            "redis://:{}@{}:{}/",
                            percent_encode(&config.password),
                            config.host,
                            config.port
                        )
                    }
                } else {
                    format!("redis://{}:{}/", config.host, config.port)
                }
            } else {
                config.connection_string.clone()
            };
            let client =
                ::redis::Client::open(conn_url).map_err(|e| AppError::new(e.to_string()))?;
            let manager = redis::RedisConnection::connect(&client)
                .await
                .map_err(|e| AppError::new(e.to_string()))?;
            let driver = Arc::new(redis::RedisDriver::new(client, manager).await);
            if !config.database.is_empty() {
                let _ = driver.set_database(&config.database).await;
            }
            Ok(driver)
        }
        t => Err(AppError::new(format!("Unsupported db type: {t}"))),
    }
}
