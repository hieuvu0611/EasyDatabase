// The control connection is deliberately not auto-reconnecting: a server restart
// must not redirect a pending unblock to a new server instance.
#![allow(deprecated)]

use std::future::Future;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use super::{format_redis_value, parse_redis_command, RedisDriver};
use crate::error::AppError;
use crate::model::QueryResult;
use redis::aio::ConnectionLike;
use tokio::sync::watch;

pub(super) fn supports(sql: &str) -> bool {
    let args = parse_redis_command(sql);
    let Some(command) = args.first() else {
        return false;
    };
    match command.to_ascii_uppercase().as_str() {
        "BLPOP" | "BRPOP" | "BRPOPLPUSH" | "BLMOVE" | "BLMPOP" | "BZMPOP" | "BZPOPMIN"
        | "BZPOPMAX" => true,
        "XREAD" | "XREADGROUP" => args
            .iter()
            .skip(1)
            .take_while(|arg| !arg.eq_ignore_ascii_case("STREAMS"))
            .any(|arg| arg.eq_ignore_ascii_case("BLOCK")),
        _ => false,
    }
}

async fn server_run_id<C: ConnectionLike + Send>(conn: &mut C) -> Result<String, AppError> {
    let info: String = redis::cmd("INFO")
        .arg("SERVER")
        .query_async(conn)
        .await
        .map_err(|error| AppError::new(format!("Cannot identify Redis server: {error}")))?;
    info.lines()
        .find_map(|line| line.trim().strip_prefix("run_id:"))
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| AppError::new("Redis server did not report a run ID"))
}

#[derive(Debug)]
struct StopError {
    message: AppError,
    uncertain: bool,
}

impl StopError {
    fn safe(error: impl ToString) -> Self {
        Self {
            message: AppError::new(error),
            uncertain: false,
        }
    }
}

pub(super) async fn identify<C: ConnectionLike + Send>(
    conn: &mut C,
) -> Result<(u64, String, String), AppError> {
    let name = format!("easydatabase-{}", uuid::Uuid::new_v4());
    redis::cmd("CLIENT")
        .arg("SETNAME")
        .arg(&name)
        .query_async::<_, ()>(conn)
        .await
        .map_err(|error| AppError::new(format!("Cannot tag Redis client: {error}")))?;
    let id = redis::cmd("CLIENT")
        .arg("ID")
        .query_async::<_, u64>(conn)
        .await
        .map_err(|error| AppError::new(format!("Cannot identify Redis client: {error}")))?;
    Ok((id, server_run_id(conn).await?, name))
}

async fn unblock(
    driver: &RedisDriver,
    client_id: u64,
    run_id: &str,
    client_name: &str,
) -> Result<(), StopError> {
    let mut control = driver
        .client
        .get_async_connection()
        .await
        .map_err(|error| {
            StopError::safe(format!(
                "Cannot connect to Redis to stop the command: {error}"
            ))
        })?;
    if server_run_id(&mut control).await.map_err(StopError::safe)? != run_id {
        return Err(StopError::safe(
            "Redis server changed; refusing to stop a different client",
        ));
    }
    let clients: String = redis::cmd("CLIENT")
        .arg("LIST")
        .arg("ID")
        .arg(client_id)
        .query_async(&mut control)
        .await
        .map_err(|error| StopError::safe(format!("Cannot verify the Redis client: {error}")))?;
    let id_field = format!("id={client_id}");
    let name_field = format!("name={client_name}");
    let matches = clients.lines().any(|line| {
        let fields: Vec<_> = line.split_whitespace().collect();
        fields.contains(&id_field.as_str()) && fields.contains(&name_field.as_str())
    });
    if !matches {
        return Err(StopError::safe(
            "Redis client identity changed; refusing to stop a different client",
        ));
    }
    let unblocked: u64 = redis::cmd("CLIENT")
        .arg("UNBLOCK")
        .arg(client_id)
        .arg("ERROR")
        .query_async(&mut control)
        .await
        .map_err(|error| StopError {
            uncertain: matches!(
                error.kind(),
                redis::ErrorKind::IoError
                    | redis::ErrorKind::ParseError
                    | redis::ErrorKind::TypeError
            ),
            message: AppError::new(format!("Redis rejected the stop request: {error}")),
        })?;
    if unblocked == 0 {
        return Err(StopError::safe("The Redis command is no longer blocked"));
    }
    Ok(())
}

async fn wait_for_unblock<F>(attempt: F, timeout: Duration) -> Result<(), StopError>
where
    F: Future<Output = Result<(), StopError>>,
{
    tokio::time::timeout(timeout, attempt)
        .await
        .unwrap_or_else(|_| {
            Err(StopError {
                message: AppError::new("Redis stop request timed out"),
                uncertain: true,
            })
        })
}

pub(super) async fn run(
    driver: &RedisDriver,
    namespace: Option<&str>,
    sql: &str,
    mut cancel: watch::Receiver<bool>,
    report_error: Arc<dyn Fn(String) + Send + Sync>,
) -> Result<QueryResult, AppError> {
    if !supports(sql) {
        return Err(AppError::new("This Redis command cannot be stopped safely"));
    }
    if *cancel.borrow() {
        return Err(AppError::new("Redis command stopped before execution"));
    }
    driver.ensure_not_quarantined()?;
    let db = driver.resolve_db_index(namespace)?;
    let mut conn = tokio::select! {
        conn = driver.manager.lock() => conn,
        _ = cancel.changed() => return Err(AppError::new("Redis command stopped before execution")),
    };
    driver.ensure_not_quarantined()?;
    driver.reconnect_if_closed(&mut conn).await?;
    let identity = driver
        .cancellation_identity
        .read()
        .map_err(|_| AppError::new("Redis cancellation identity lock is poisoned"))?
        .clone()
        .map_err(|error| {
            AppError::new(format!("Redis query cancellation is unavailable: {error}"))
        })?;
    if *cancel.borrow() {
        return Err(AppError::new("Redis command stopped before execution"));
    }
    // Finish SELECT and update its tracked database before honoring a stop request.
    driver.select_database(&mut conn, db).await?;
    if *cancel.borrow() {
        return Err(AppError::new("Redis command stopped before execution"));
    }
    let args = parse_redis_command(sql);
    let mut command = redis::cmd(&args[0]);
    for arg in &args[1..] {
        command.arg(arg);
    }
    let uncertain_error = {
        let execution = command.query_async::<_, redis::Value>(&mut *conn);
        tokio::pin!(execution);
        loop {
            tokio::select! {
                biased;
                result = &mut execution => return result.map(format_redis_value).map_err(|error| AppError::new(error.to_string())),
                _ = cancel.changed() => {
                    let (id, run_id, name) = &identity;
                    let result = wait_for_unblock(
                        unblock(driver, *id, run_id, name), Duration::from_secs(5),
                    ).await;
                    match result {
                        Ok(()) => return execution.await.map(format_redis_value).map_err(|error| AppError::new(format!("Stop requested; the command may already have completed. {error}"))),
                        Err(error) => {
                            if error.uncertain {
                                driver.cancellation_quarantined.store(true, Ordering::Release);
                                break error.message;
                            } else {
                                report_error(format!("Could not stop the Redis command: {}. It may still be running.", error.message));
                            }
                        }
                    }
                }
            }
        }
    };
    conn.task.abort();
    if let Err(error) = (&mut conn.task).await {
        if !error.is_cancelled() {
            return Err(AppError::new(format!(
                "Redis connection task failed while stopping: {error}"
            )));
        }
    }
    Err(AppError::new(format!("Could not confirm the Redis stop request: {uncertain_error}. The execution connection was closed; the command may already have completed. Disconnect and reconnect.")))
}

#[cfg(test)]
include!("redis_cancellation_tests.rs");
