use crate::error::AppError;

pub mod ssh;

pub async fn connect_postgres(
    url: &str,
    max_connections: u32,
    acquire_timeout_sec: u64,
    statement_timeout_ms: Option<u64>,
) -> Result<sqlx::PgPool, AppError> {
    let mut opts = sqlx::postgres::PgPoolOptions::new()
        .max_connections(max_connections)
        .acquire_timeout(std::time::Duration::from_secs(acquire_timeout_sec));

    if let Some(timeout_ms) = statement_timeout_ms {
        opts = opts.after_connect(move |conn, _meta| {
            Box::pin(async move {
                sqlx::query(&format!("SET statement_timeout = {}", timeout_ms))
                    .execute(conn)
                    .await?;
                Ok(())
            })
        });
    }

    opts.connect(url).await.map_err(AppError::from)
}

pub async fn connect_mysql(
    url: &str,
    max_connections: u32,
    acquire_timeout_sec: u64,
    statement_timeout_ms: Option<u64>,
) -> Result<sqlx::MySqlPool, AppError> {
    let mut opts = sqlx::mysql::MySqlPoolOptions::new()
        .max_connections(max_connections)
        .acquire_timeout(std::time::Duration::from_secs(acquire_timeout_sec));

    if let Some(timeout_ms) = statement_timeout_ms {
        opts = opts.after_connect(move |conn, _meta| {
            Box::pin(async move {
                sqlx::query(&format!("SET max_execution_time = {}", timeout_ms))
                    .execute(conn)
                    .await?;
                Ok(())
            })
        });
    }

    opts.connect(url).await.map_err(AppError::from)
}

/// Returns the client plus the default database from the connection string
/// (the `/dbname` path segment), if one was specified.
#[cfg(test)]
pub async fn connect_mongo(url: &str) -> Result<(mongodb::Client, Option<String>), AppError> {
    let opts = mongo_options(url).await?;
    let default_db = opts.default_database.clone();
    let client = mongodb::Client::with_options(opts).map_err(|e| AppError::new(e.to_string()))?;
    Ok((client, default_db))
}

pub(crate) async fn mongo_options(url: &str) -> Result<mongodb::options::ClientOptions, AppError> {
    let mut opts = mongodb::options::ClientOptions::parse(url)
        .await
        .map_err(|e| AppError::new(e.to_string()))?;
    opts.server_selection_timeout = Some(std::time::Duration::from_secs(5));
    opts.connect_timeout = Some(std::time::Duration::from_secs(5));
    Ok(opts)
}
