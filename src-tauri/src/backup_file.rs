//! Stage a backup beside its destination before publishing it.

use std::future::Future;
use std::path::{Component, Path, PathBuf};

use crate::backup_cancellation::BackupCancellation;
use crate::drivers::Driver;
use crate::error::AppError;

pub(crate) fn validate_user_output_path(raw: &str) -> Result<PathBuf, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::new("Output path cannot be empty"));
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(AppError::new("Output path must be an absolute path"));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(AppError::new(
            "Output path must not contain '..' traversal segments",
        ));
    }
    if path.file_name().is_none() {
        return Err(AppError::new("Output path must include a file name"));
    }
    if path.is_dir() {
        return Err(AppError::new("Output path points to an existing directory"));
    }
    Ok(path)
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum BackupOutcome {
    Completed,
    Cancelled,
}

pub(crate) async fn write_backup(
    driver: &dyn Driver,
    namespace: Option<&str>,
    destination: &Path,
) -> Result<(), AppError> {
    write_staged(destination, |path| async move {
        driver.backup_to_path_in(namespace, &path).await
    })
    .await
}

async fn write_staged<F, Fut>(destination: &Path, write: F) -> Result<(), AppError>
where
    F: FnOnce(PathBuf) -> Fut,
    Fut: Future<Output = Result<(), AppError>>,
{
    let cancellation = BackupCancellation::default();
    write_staged_cancellable(destination, &cancellation, write)
        .await
        .map(|_| ())
}

#[cfg(test)]
pub(crate) async fn write_backup_cancellable(
    driver: &dyn Driver,
    namespace: Option<&str>,
    destination: &Path,
    cancellation: &BackupCancellation,
) -> Result<BackupOutcome, AppError> {
    write_backup_cancellable_with_progress(driver, namespace, destination, cancellation, &|_| {})
        .await
}

pub(crate) async fn write_backup_cancellable_with_progress(
    driver: &dyn Driver,
    namespace: Option<&str>,
    destination: &Path,
    cancellation: &BackupCancellation,
    on_progress: &(dyn Fn(crate::drivers::BackupProgress) + Send + Sync),
) -> Result<BackupOutcome, AppError> {
    write_staged_cancellable(destination, cancellation, |path| async move {
        driver
            .backup_to_path_cancellable_with_progress_in(
                namespace,
                &path,
                cancellation,
                on_progress,
            )
            .await
    })
    .await
}

async fn write_staged_cancellable<F, Fut>(
    destination: &Path,
    cancellation: &BackupCancellation,
    write: F,
) -> Result<BackupOutcome, AppError>
where
    F: FnOnce(PathBuf) -> Fut,
    Fut: Future<Output = Result<(), AppError>>,
{
    destination
        .file_name()
        .ok_or_else(|| AppError::new("Backup destination must be a file"))?;
    let temporary_name = format!(".easydatabase-{}.part", uuid::Uuid::new_v4());
    let temporary_dir = destination.with_file_name(temporary_name);
    let temporary = temporary_dir.join("backup");

    let mut directory = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        directory.mode(0o700);
    }
    directory
        .create(&temporary_dir)
        .map_err(|e| AppError::new(format!("Failed to create temporary backup directory: {e}")))?;

    // Reserve a unique path before passing it to the driver.
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    if let Err(error) = options.open(&temporary).await {
        return match tokio::fs::remove_dir(&temporary_dir).await {
            Ok(()) => Err(AppError::new(format!(
                "Failed to create temporary backup: {error}"
            ))),
            Err(cleanup) => Err(AppError::new(format!(
                "Failed to create temporary backup: {error}; failed to remove {}: {cleanup}",
                temporary_dir.display()
            ))),
        };
    }

    let result = match write(temporary.clone()).await {
        Ok(()) if !cancellation.begin_publish() => Ok(BackupOutcome::Cancelled),
        Ok(()) => tokio::fs::rename(&temporary, destination)
            .await
            .map(|()| BackupOutcome::Completed)
            .map_err(|e| AppError::new(format!("Failed to publish backup: {e}"))),
        Err(_) if cancellation.was_interrupted() => Ok(BackupOutcome::Cancelled),
        Err(error) => Err(error),
    };
    let cleanup = tokio::fs::remove_dir_all(&temporary_dir).await;
    match (result, cleanup) {
        (Ok(outcome), Ok(())) => Ok(outcome),
        (Err(error), Ok(())) => Err(error),
        (Ok(BackupOutcome::Completed), Err(cleanup)) => Err(AppError::new(format!(
            "Backup was published, but failed to remove {}: {cleanup}",
            temporary_dir.display()
        ))),
        (Ok(BackupOutcome::Cancelled), Err(cleanup)) => Err(AppError::new(format!(
            "Backup was cancelled, but failed to remove {}: {cleanup}",
            temporary_dir.display()
        ))),
        (Err(error), Err(cleanup)) => Err(AppError::new(format!(
            "{error}; failed to remove {}: {cleanup}",
            temporary_dir.display()
        ))),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancellation_during_dump_preserves_destination_and_cleans_staging() {
        use tokio::io::AsyncWriteExt;

        let dir = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&dir).await.unwrap();
        let destination = dir.join("backup.sql");
        tokio::fs::write(&destination, b"original").await.unwrap();
        let cancellation = BackupCancellation::default();
        let result = write_staged_cancellable(&destination, &cancellation, |path| async {
            let file = tokio::fs::File::create(path).await.unwrap();
            let mut writer =
                crate::backup_cancellation::CancellableWriter::new(file, &cancellation);
            writer.write_all(b"partial").await.unwrap();
            assert!(cancellation.cancel());
            writer
                .write_all(b"more")
                .await
                .map_err(|e| AppError::new(e.to_string()))
        })
        .await
        .unwrap();
        assert_eq!(result, BackupOutcome::Cancelled);
        assert_eq!(tokio::fs::read(&destination).await.unwrap(), b"original");
        let mut entries = tokio::fs::read_dir(&dir).await.unwrap();
        assert!(entries.next_entry().await.unwrap().is_some());
        assert!(entries.next_entry().await.unwrap().is_none());
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    async fn cancellation_before_publication_discards_a_completed_dump() {
        let dir = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&dir).await.unwrap();
        let destination = dir.join("backup.sql");
        tokio::fs::write(&destination, b"original").await.unwrap();
        let cancellation = BackupCancellation::default();
        let result = write_staged_cancellable(&destination, &cancellation, |path| async {
            tokio::fs::write(path, b"complete").await.unwrap();
            assert!(cancellation.cancel());
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(result, BackupOutcome::Cancelled);
        assert_eq!(tokio::fs::read(&destination).await.unwrap(), b"original");
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    async fn cancellation_does_not_hide_an_unrelated_dump_error() {
        let dir = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&dir).await.unwrap();
        let destination = dir.join("backup.sql");
        let cancellation = BackupCancellation::default();
        let error = write_staged_cancellable(&destination, &cancellation, |_path| async {
            assert!(cancellation.cancel());
            Err(AppError::new("database error"))
        })
        .await
        .unwrap_err();
        assert_eq!(error.0, "database error");
        assert!(!destination.exists());
        assert!(tokio::fs::read_dir(&dir)
            .await
            .unwrap()
            .next_entry()
            .await
            .unwrap()
            .is_none());
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    async fn failure_preserves_existing_backup_and_removes_partial_file() {
        let dir = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&dir).await.unwrap();
        let destination = dir.join("backup.sql");
        tokio::fs::write(&destination, b"original").await.unwrap();
        let result = write_staged(&destination, |path| async move {
            tokio::fs::write(path, b"partial").await.unwrap();
            Err(AppError::new("dump failed"))
        })
        .await;
        assert_eq!(result.unwrap_err().0, "dump failed");
        assert_eq!(tokio::fs::read(&destination).await.unwrap(), b"original");
        let mut entries = tokio::fs::read_dir(&dir).await.unwrap();
        assert!(entries.next_entry().await.unwrap().is_some());
        assert!(entries.next_entry().await.unwrap().is_none());
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    async fn success_replaces_destination_with_complete_backup() {
        let dir = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&dir).await.unwrap();
        let destination = dir.join("backup.sql");
        tokio::fs::write(&destination, b"original").await.unwrap();
        write_staged(&destination, |path| async move {
            tokio::fs::write(path, b"complete").await.unwrap();
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(tokio::fs::read(&destination).await.unwrap(), b"complete");
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    async fn publish_failure_cleans_up_the_temporary_backup() {
        let dir = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&dir).await.unwrap();
        let destination = dir.join("existing-directory");
        tokio::fs::create_dir(&destination).await.unwrap();
        let error = write_staged(&destination, |path| async move {
            tokio::fs::write(path, b"complete").await.unwrap();
            Ok(())
        })
        .await
        .unwrap_err();
        assert!(error.0.contains("Failed to publish backup"));
        let mut entries = tokio::fs::read_dir(&dir).await.unwrap();
        assert_eq!(
            entries.next_entry().await.unwrap().unwrap().path(),
            destination
        );
        assert!(entries.next_entry().await.unwrap().is_none());
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires BACKUP_FILE_TEST_PG_URL pointing to a disposable PostgreSQL database"]
    async fn postgres_backup_is_published_only_after_success() {
        use crate::drivers::postgres::PostgresDriver;
        use std::collections::HashMap;
        use std::sync::RwLock;

        let url = std::env::var("BACKUP_FILE_TEST_PG_URL").unwrap();
        let pool = sqlx::PgPool::connect(&url).await.unwrap();
        sqlx::raw_sql("DROP TABLE IF EXISTS backup_file_test; CREATE TABLE backup_file_test (id integer PRIMARY KEY); INSERT INTO backup_file_test VALUES (42)")
            .execute(&pool).await.unwrap();
        let driver = PostgresDriver {
            pool: pool.clone(),
            schema: RwLock::new("public".into()),
            type_cache: RwLock::new(HashMap::new()),
        };
        let dir = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&dir).await.unwrap();
        let destination = dir.join("backup.sql");
        tokio::fs::write(&destination, b"original").await.unwrap();
        write_backup(&driver, Some("public"), &destination)
            .await
            .unwrap();
        let backup = tokio::fs::read_to_string(&destination).await.unwrap();
        assert!(backup.contains("backup_file_test"));
        assert!(backup.contains("42"));
        pool.close().await;
        assert!(write_backup(&driver, Some("public"), &destination)
            .await
            .is_err());
        assert_eq!(
            tokio::fs::read_to_string(&destination).await.unwrap(),
            backup
        );
        let mut entries = tokio::fs::read_dir(&dir).await.unwrap();
        assert!(entries.next_entry().await.unwrap().is_some());
        assert!(entries.next_entry().await.unwrap().is_none());
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires BACKUP_FILE_TEST_PG_URL pointing to a disposable PostgreSQL database"]
    async fn postgres_backup_cancellation_preserves_existing_file() {
        use crate::drivers::postgres::PostgresDriver;
        use std::collections::HashMap;
        use std::sync::{Arc, RwLock};

        let url = std::env::var("BACKUP_FILE_TEST_PG_URL").unwrap();
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .unwrap();
        sqlx::raw_sql("DROP TABLE IF EXISTS backup_cancel_test; CREATE TABLE backup_cancel_test AS SELECT n AS id, repeat('x', 1000) AS payload FROM generate_series(1, 100000) AS n")
            .execute(&pool).await.unwrap();
        let driver = Arc::new(PostgresDriver {
            pool,
            schema: RwLock::new("public".into()),
            type_cache: RwLock::new(HashMap::new()),
        });
        let dir = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&dir).await.unwrap();
        let destination = dir.join("backup.sql");
        tokio::fs::write(&destination, b"original").await.unwrap();
        let cancellation = Arc::new(BackupCancellation::default());
        let task_driver = driver.clone();
        let task_cancel = cancellation.clone();
        let task_path = destination.clone();
        let task = tokio::spawn(async move {
            write_backup_cancellable(
                task_driver.as_ref(),
                Some("public"),
                &task_path,
                &task_cancel,
            )
            .await
        });
        tokio::time::timeout(std::time::Duration::from_secs(60), async {
            loop {
                let mut entries = tokio::fs::read_dir(&dir).await.unwrap();
                while let Some(entry) = entries.next_entry().await.unwrap() {
                    let staged = entry.path().join("backup");
                    if tokio::fs::metadata(staged)
                        .await
                        .is_ok_and(|m| m.len() > 65536)
                    {
                        return;
                    }
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(cancellation.cancel());
        assert_eq!(task.await.unwrap().unwrap(), BackupOutcome::Cancelled);
        tokio::time::timeout(
            std::time::Duration::from_secs(30),
            sqlx::query("SELECT 1").execute(&driver.pool),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(tokio::fs::read(&destination).await.unwrap(), b"original");
        let mut entries = tokio::fs::read_dir(&dir).await.unwrap();
        assert!(entries.next_entry().await.unwrap().is_some());
        assert!(entries.next_entry().await.unwrap().is_none());
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn backup_is_not_readable_by_other_users() {
        use std::os::unix::fs::PermissionsExt;

        let destination = std::env::temp_dir().join(format!("ed-backup-{}", uuid::Uuid::new_v4()));
        write_staged(&destination, |path| async move {
            tokio::fs::write(path, b"private").await.unwrap();
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(
            tokio::fs::metadata(&destination)
                .await
                .unwrap()
                .permissions()
                .mode()
                & 0o077,
            0
        );
        tokio::fs::remove_file(destination).await.unwrap();
    }

    #[test]
    fn validate_user_output_path_rejects_relative_traversal_and_directories() {
        assert!(validate_user_output_path("").is_err());
        assert!(validate_user_output_path("relative/backup.sql").is_err());
        assert!(validate_user_output_path("/tmp/../etc/passwd").is_err());
        let dir = std::env::temp_dir().join(format!("ed-path-check-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        assert!(validate_user_output_path(&dir.to_string_lossy()).is_err());
        let valid_file = dir.join("export.sql");
        assert_eq!(
            validate_user_output_path(&valid_file.to_string_lossy()).unwrap(),
            valid_file
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
