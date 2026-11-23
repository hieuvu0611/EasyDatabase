//! PostgreSQL transactional restore (batch and O(1)-RAM streaming).

use sqlx::{Connection, PgConnection, PgPool};

use super::{exec, quote_ident};
use crate::drivers::{RestoreStatementRx, ScriptOutcome};
use crate::error::AppError;

const SAVEPOINT: &str = "SAVEPOINT ed_restore_stmt";
const RELEASE_SAVEPOINT: &str = "RELEASE SAVEPOINT ed_restore_stmt";
const ROLLBACK_TO_SAVEPOINT: &str = "ROLLBACK TO SAVEPOINT ed_restore_stmt";

async fn begin_restore_connection(pool: &PgPool) -> Result<PgConnection, AppError> {
    let mut conn = pool.acquire().await?.detach();
    // Best-effort on detached connection before BEGIN so restricted roles never abort the tx.
    let _ = exec(&mut conn, "SET idle_in_transaction_session_timeout = 0").await;
    Ok(conn)
}

async fn configure_restore_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    target_schema: &str,
) -> Result<(), AppError> {
    exec(tx, "SET LOCAL statement_timeout = 0").await?;
    if !target_schema.is_empty() && target_schema != "*" {
        exec(
            tx,
            &format!(
                "SET LOCAL search_path TO {}, public",
                quote_ident(target_schema)
            ),
        )
        .await?;
    }
    Ok(())
}

async fn run_restore_statement(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    stmt: &str,
    position_label: &str,
    continue_on_error: bool,
    outcome: &mut ScriptOutcome,
) -> Result<(), AppError> {
    if continue_on_error {
        exec(tx, SAVEPOINT).await?;
    }
    match exec(tx, stmt).await {
        Ok(_) if continue_on_error => {
            exec(tx, RELEASE_SAVEPOINT).await?;
            Ok(())
        }
        Ok(_) => Ok(()),
        Err(e) => {
            let message = format!("Error at statement {position_label}: {e}");
            if !continue_on_error {
                return Err(AppError::new(format!(
                    "{message}. All changes were rolled back."
                )));
            }
            exec(tx, ROLLBACK_TO_SAVEPOINT).await?;
            exec(tx, RELEASE_SAVEPOINT).await?;
            *outcome = std::mem::take(outcome).with_error(message);
            Ok(())
        }
    }
}

/// Replay `statements` on one detached connection in one transaction with `statement_timeout = 0`.
pub(crate) async fn execute_script(
    pool: &PgPool,
    target_schema: &str,
    statements: &[String],
    continue_on_error: bool,
    on_progress: &(dyn Fn(usize) + Send + Sync),
    cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
) -> Result<ScriptOutcome, AppError> {
    let total = statements.len();
    let mut conn = begin_restore_connection(pool).await?;
    let mut tx = conn.begin().await?;
    configure_restore_tx(&mut tx, target_schema).await?;

    let mut outcome = ScriptOutcome::default();
    for (i, stmt) in statements.iter().enumerate() {
        if crate::restore_cancellation::cancelled(cancellation) {
            tx.rollback().await?;
            let _ = sqlx::Connection::close(conn).await;
            return Ok(outcome.cancelled());
        }
        let label = format!("{}/{}", i + 1, total);
        if let Err(err) =
            run_restore_statement(&mut tx, stmt, &label, continue_on_error, &mut outcome).await
        {
            tx.rollback().await?;
            let _ = sqlx::Connection::close(conn).await;
            return Err(err);
        }
        on_progress(i + 1);
    }
    if !crate::restore_cancellation::begin_finish(cancellation) {
        tx.rollback().await?;
        let _ = sqlx::Connection::close(conn).await;
        return Ok(outcome.cancelled());
    }
    tx.commit().await?;
    sqlx::Connection::close(conn).await?;
    Ok(outcome)
}

/// Stream statements from a bounded channel on one detached connection in one transaction.
pub(crate) async fn execute_script_stream(
    pool: &PgPool,
    target_schema: &str,
    mut statements: RestoreStatementRx,
    continue_on_error: bool,
    on_progress: &(dyn Fn(usize, u64) + Send + Sync),
    cancellation: Option<&crate::restore_cancellation::RestoreCancellation>,
) -> Result<ScriptOutcome, AppError> {
    let mut conn = begin_restore_connection(pool).await?;
    let mut tx = conn.begin().await?;
    configure_restore_tx(&mut tx, target_schema).await?;

    let mut outcome = ScriptOutcome::default();
    let mut count = 0usize;
    while let Some(stmt) = statements.recv().await {
        if crate::restore_cancellation::cancelled(cancellation) {
            tx.rollback().await?;
            let _ = sqlx::Connection::close(conn).await;
            return Ok(outcome.cancelled());
        }
        count += 1;
        let label = count.to_string();
        if let Err(err) =
            run_restore_statement(&mut tx, &stmt.sql, &label, continue_on_error, &mut outcome).await
        {
            tx.rollback().await?;
            let _ = sqlx::Connection::close(conn).await;
            return Err(err);
        }
        on_progress(count, stmt.bytes_read);
    }
    if !crate::restore_cancellation::begin_finish(cancellation) {
        tx.rollback().await?;
        let _ = sqlx::Connection::close(conn).await;
        return Ok(outcome.cancelled());
    }
    tx.commit().await?;
    sqlx::Connection::close(conn).await?;
    Ok(outcome)
}
