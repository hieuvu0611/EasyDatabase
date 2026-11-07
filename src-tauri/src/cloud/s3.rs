//! Move files between the local disk and an S3 bucket via `object_store`.

use std::path::Path;
use std::sync::{Arc, Mutex};

use futures_util::{StreamExt, TryStreamExt};
use object_store::aws::AmazonS3Builder;
use object_store::path::Path as ObjectPath;
use object_store::{MultipartUpload, ObjectStore, ObjectStoreExt};
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::aws_credentials;
use crate::commands::settings::{S3AuthMode, S3Config};
use crate::error::AppError;

const KEYCHAIN_ENTRY: &str = "s3_secret_access_key";
const CHUNK_BYTES: usize = 8 * 1024 * 1024;
const MAX_IN_FLIGHT_PARTS: usize = 4;

#[derive(Debug, Clone, Serialize)]
pub struct RemoteObject {
    pub key: String,
    pub size: u64,
    /// RFC 3339 UTC.
    pub last_modified: String,
}

/// The secret read from the keychain, kept for the process lifetime: every S3 call
/// builds a store, and on macOS each keychain read can raise its own access prompt.
static SECRET_CACHE: Mutex<Option<String>> = Mutex::new(None);

pub fn read_secret() -> Result<String, AppError> {
    cached_or_load(&SECRET_CACHE, || {
        keyring::Entry::new("easydatabase", KEYCHAIN_ENTRY)
            .and_then(|e| e.get_password())
            .map_err(|_| AppError::new("S3 secret key is not set"))
    })
}

pub fn write_secret(secret: &str) -> Result<(), AppError> {
    keyring::Entry::new("easydatabase", KEYCHAIN_ENTRY)
        .and_then(|e| e.set_password(secret))
        .map_err(|e| AppError::new(format!("Cannot store S3 secret: {e}")))?;
    *lock(&SECRET_CACHE) = Some(secret.to_string());
    Ok(())
}

/// Return the cached value, or load it once; a failed load is not cached so a secret
/// saved later is picked up.
fn cached_or_load(
    cache: &Mutex<Option<String>>,
    load: impl FnOnce() -> Result<String, AppError>,
) -> Result<String, AppError> {
    let mut guard = lock(cache);
    if let Some(secret) = guard.as_ref() {
        return Ok(secret.clone());
    }
    let secret = load()?;
    *guard = Some(secret.clone());
    Ok(secret)
}

/// A poisoned lock only means another thread panicked mid-access; the value is still valid.
fn lock(cache: &Mutex<Option<String>>) -> std::sync::MutexGuard<'_, Option<String>> {
    cache
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Async because `Default` mode resolves the machine's AWS credential chain first.
pub async fn build_store(cfg: &S3Config) -> Result<Arc<dyn ObjectStore>, AppError> {
    let builder = AmazonS3Builder::new()
        .with_region(&cfg.region)
        .with_bucket_name(&cfg.bucket);
    let mut builder = match cfg.auth_mode {
        S3AuthMode::Static => {
            if cfg.access_key_id.trim().is_empty() {
                return Err(AppError::new("S3 access key ID is not set"));
            }
            builder
                .with_access_key_id(cfg.access_key_id.trim())
                .with_secret_access_key(read_secret()?)
        }
        S3AuthMode::Default => builder
            .with_credentials(aws_credentials::machine_provider(&cfg.profile, &cfg.region).await?),
    };
    let endpoint = cfg.endpoint.trim();
    if !endpoint.is_empty() {
        builder = builder
            .with_endpoint(endpoint)
            .with_allow_http(endpoint.starts_with("http://"))
            .with_virtual_hosted_style_request(false);
    }
    Ok(Arc::new(builder.build().map_err(err)?))
}

/// Stream `local` to `key` in multipart chunks; `on_progress(percent)` after each chunk.
pub async fn upload_file(
    store: &dyn ObjectStore,
    local: &Path,
    key: &str,
    on_progress: impl Fn(u32),
    cancellation: &crate::backup_cancellation::BackupCancellation,
) -> Result<bool, AppError> {
    if cancellation.is_cancelled() {
        return Ok(false);
    }
    let mut file = tokio::fs::File::open(local).await.map_err(err)?;
    let total = file.metadata().await.map_err(err)?.len().max(1);
    let mut upload = store
        .put_multipart(&ObjectPath::from(key))
        .await
        .map_err(err)?;
    let mut parts = tokio::task::JoinSet::new();
    let mut buf = vec![0u8; CHUNK_BYTES];
    let mut sent: u64 = 0;
    loop {
        if cancellation.is_cancelled() {
            return abort_upload(upload.as_mut(), &mut parts, None).await;
        }
        let mut n = 0;
        while n < buf.len() {
            match file.read(&mut buf[n..]).await {
                Ok(0) => break,
                Ok(read) => n += read,
                Err(error) => {
                    return abort_upload(upload.as_mut(), &mut parts, Some(err(error))).await
                }
            }
            if cancellation.is_cancelled() {
                return abort_upload(upload.as_mut(), &mut parts, None).await;
            }
        }
        if n == 0 {
            break;
        }
        if parts.len() >= MAX_IN_FLIGHT_PARTS {
            if let Err(error) = wait_for_part(&mut parts, cancellation).await {
                return abort_upload(upload.as_mut(), &mut parts, error).await;
            }
        }
        if cancellation.is_cancelled() {
            return abort_upload(upload.as_mut(), &mut parts, None).await;
        }
        parts.spawn(upload.put_part(buf[..n].to_vec().into()));
        sent += n as u64;
        on_progress(percent(sent, total));
    }
    while !parts.is_empty() {
        if let Err(error) = wait_for_part(&mut parts, cancellation).await {
            return abort_upload(upload.as_mut(), &mut parts, error).await;
        }
    }
    if !cancellation.begin_publish() {
        return abort_upload(upload.as_mut(), &mut parts, None).await;
    }
    if let Err(error) = upload.complete().await {
        return abort_upload(
            upload.as_mut(),
            &mut parts,
            Some(AppError::new(format!(
                "S3 upload finalization failed; the object may have been published: {error}"
            ))),
        )
        .await;
    }
    Ok(true)
}

async fn wait_for_part(
    parts: &mut tokio::task::JoinSet<object_store::Result<()>>,
    cancellation: &crate::backup_cancellation::BackupCancellation,
) -> Result<(), Option<AppError>> {
    tokio::select! {
        biased;
        result = parts.join_next() => match result {
            Some(result) => part_result(result).map_err(Some),
            None => Ok(()),
        },
        _ = cancellation.cancelled() => Err(None),
    }
}

fn part_result(
    result: Result<object_store::Result<()>, tokio::task::JoinError>,
) -> Result<(), AppError> {
    result.map_err(err)?.map_err(err)
}

async fn abort_upload(
    upload: &mut dyn MultipartUpload,
    parts: &mut tokio::task::JoinSet<object_store::Result<()>>,
    error: Option<AppError>,
) -> Result<bool, AppError> {
    parts.shutdown().await;
    match (error, upload.abort().await) {
        (None, Ok(())) => Ok(false),
        (Some(error), Ok(())) => Err(error),
        (error, Err(cleanup)) => Err(AppError::new(format!(
            "{}S3: failed to abort multipart upload: {cleanup}",
            error.map(|error| format!("{error}; ")).unwrap_or_default()
        ))),
    }
}

/// Stream `key` into `local`; removes the partial file on failure.
pub async fn download_file(
    store: &dyn ObjectStore,
    key: &str,
    local: &Path,
    on_progress: impl Fn(u32),
    cancellation: &crate::backup_cancellation::BackupCancellation,
) -> Result<bool, AppError> {
    let mut created = false;
    let result = async {
        if cancellation.is_cancelled() {
            return Ok(false);
        }
        let path = ObjectPath::from(key);
        let got = tokio::select! {
            biased;
            result = store.get(&path) => result.map_err(err)?,
            _ = cancellation.cancelled() => return Ok(false),
        };
        let total = got.meta.size.max(1);
        let mut stream = got.into_stream();
        let mut file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(local)
            .await
            .map_err(err)?;
        created = true;
        let mut received: u64 = 0;
        loop {
            let next = tokio::select! {
                biased;
                result = stream.next() => result,
                _ = cancellation.cancelled() => return Ok(false),
            };
            let Some(chunk) = next else { break };
            let chunk = chunk.map_err(err)?;
            if cancellation.is_cancelled() {
                return Ok(false);
            }
            file.write_all(&chunk).await.map_err(err)?;
            received += chunk.len() as u64;
            on_progress(percent(received, total));
        }
        file.flush().await.map_err(err)?;
        Ok(cancellation.begin_publish())
    }
    .await;
    if created && !matches!(result, Ok(true)) {
        if let Err(cleanup) = tokio::fs::remove_file(local).await {
            if cleanup.kind() != std::io::ErrorKind::NotFound {
                let original = match result {
                    Err(error) => format!("{error}; "),
                    Ok(_) => String::new(),
                };
                return Err(AppError::new(format!(
                    "{original}S3: failed to remove incomplete download: {cleanup}"
                )));
            }
        }
    }
    result
}

/// Objects under `prefix`, newest first.
pub async fn list(store: &dyn ObjectStore, prefix: &str) -> Result<Vec<RemoteObject>, AppError> {
    let prefix = ObjectPath::from(prefix);
    let mut items: Vec<RemoteObject> = store
        .list(Some(&prefix))
        .map_ok(|m| RemoteObject {
            key: m.location.to_string(),
            size: m.size,
            last_modified: m.last_modified.to_rfc3339(),
        })
        .try_collect()
        .await
        .map_err(err)?;
    items.sort_by(|a, b| b.last_modified.cmp(&a.last_modified));
    Ok(items)
}

pub async fn delete(store: &dyn ObjectStore, key: &str) -> Result<(), AppError> {
    store.delete(&ObjectPath::from(key)).await.map_err(err)
}

fn percent(done: u64, total: u64) -> u32 {
    u32::try_from(done.min(total) * 100 / total).unwrap_or(100)
}

fn err(e: impl std::fmt::Display) -> AppError {
    AppError::new(format!("S3: {e}"))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    #[test]
    fn secret_is_loaded_once_and_failures_are_not_cached() {
        let cache = Mutex::new(None);
        assert!(cached_or_load(&cache, || Err(AppError::new("missing"))).is_err());
        let calls = std::cell::Cell::new(0);
        let load = || {
            calls.set(calls.get() + 1);
            Ok("s3cret".to_string())
        };
        assert_eq!(cached_or_load(&cache, load).unwrap(), "s3cret");
        assert_eq!(cached_or_load(&cache, load).unwrap(), "s3cret");
        assert_eq!(calls.get(), 1);
    }

    use super::*;
    use object_store::memory::InMemory;

    #[derive(Debug)]
    struct AbortProbe {
        active: Arc<std::sync::atomic::AtomicBool>,
        called: Arc<std::sync::atomic::AtomicBool>,
        fail: bool,
    }

    #[async_trait::async_trait]
    impl MultipartUpload for AbortProbe {
        fn put_part(&mut self, _data: object_store::PutPayload) -> object_store::UploadPart {
            unreachable!("test starts the in-flight part separately")
        }

        async fn complete(&mut self) -> object_store::Result<object_store::PutResult> {
            unreachable!("test exercises abort only")
        }

        async fn abort(&mut self) -> object_store::Result<()> {
            assert!(!self.active.load(std::sync::atomic::Ordering::SeqCst));
            self.called.store(true, std::sync::atomic::Ordering::SeqCst);
            if self.fail {
                Err(object_store::Error::Generic {
                    store: "test",
                    source: Box::new(std::io::Error::other("abort refused")),
                })
            } else {
                Ok(())
            }
        }
    }

    #[tokio::test]
    async fn abort_stops_inflight_parts_and_preserves_cleanup_and_transfer_errors() {
        struct ActivePart(Arc<std::sync::atomic::AtomicBool>);
        impl Drop for ActivePart {
            fn drop(&mut self) {
                self.0.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }

        let active = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let called = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mut upload = AbortProbe {
            active: active.clone(),
            called: called.clone(),
            fail: true,
        };
        let mut parts = tokio::task::JoinSet::new();
        let (started, ready) = tokio::sync::oneshot::channel();
        let part_active = active.clone();
        parts.spawn(async move {
            part_active.store(true, std::sync::atomic::Ordering::SeqCst);
            let _guard = ActivePart(part_active);
            started.send(()).unwrap();
            std::future::pending::<object_store::Result<()>>().await
        });
        ready.await.unwrap();
        let result =
            abort_upload(&mut upload, &mut parts, Some(AppError::new("part failed"))).await;
        let message = result.unwrap_err().to_string();
        assert!(message.contains("part failed"));
        assert!(message.contains("failed to abort multipart upload"));
        assert!(message.contains("abort refused"));
        assert!(called.load(std::sync::atomic::Ordering::SeqCst));
        assert!(parts.is_empty());
    }

    #[tokio::test]
    async fn abort_failure_is_not_reported_as_successful_cancellation() {
        let active = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let called = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mut upload = AbortProbe {
            active,
            called: called.clone(),
            fail: true,
        };
        let result = abort_upload(&mut upload, &mut tokio::task::JoinSet::new(), None).await;
        assert!(result.unwrap_err().to_string().contains("abort refused"));
        assert!(called.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[tokio::test]
    async fn cancellation_interrupts_a_stalled_part_before_aborting_upload() {
        let state = Arc::new(crate::backup_cancellation::BackupCancellation::default());
        let active = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let called = Arc::new(std::sync::atomic::AtomicBool::new(false));
        struct ActivePart(Arc<std::sync::atomic::AtomicBool>);
        impl Drop for ActivePart {
            fn drop(&mut self) {
                self.0.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let mut parts = tokio::task::JoinSet::new();
        let (started, ready) = tokio::sync::oneshot::channel();
        let running = active.clone();
        parts.spawn(async move {
            running.store(true, std::sync::atomic::Ordering::SeqCst);
            let _guard = ActivePart(running);
            started.send(()).unwrap();
            std::future::pending::<object_store::Result<()>>().await
        });
        ready.await.unwrap();
        let cancel = state.clone();
        let waiting = tokio::spawn(async move {
            let result = wait_for_part(&mut parts, &cancel).await;
            let mut upload = AbortProbe {
                active,
                called,
                fail: false,
            };
            assert!(matches!(result, Err(None)));
            abort_upload(&mut upload, &mut parts, None).await
        });
        assert!(state.cancel());
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(!outcome);
    }

    #[tokio::test]
    async fn cancellation_interrupts_a_stalled_download_and_removes_partial_file() {
        use object_store::throttle::{ThrottleConfig, ThrottledStore};

        let store = ThrottledStore::new(
            InMemory::new(),
            ThrottleConfig {
                wait_get_per_byte: std::time::Duration::from_secs(30),
                ..Default::default()
            },
        );
        store
            .put(&ObjectPath::from("slow"), vec![42].into())
            .await
            .unwrap();
        let dst = std::env::temp_dir().join(format!("ed-s3-stalled-{}", uuid::Uuid::new_v4()));
        let state = Arc::new(crate::backup_cancellation::BackupCancellation::default());
        let worker_state = state.clone();
        let worker_path = dst.clone();
        let task = tokio::spawn(async move {
            download_file(&store, "slow", &worker_path, |_| {}, &worker_state).await
        });
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while !dst.exists() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(state.cancel());
        let result = tokio::time::timeout(std::time::Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(!result);
        assert!(!dst.exists());
    }

    #[tokio::test]
    async fn uploads_lists_downloads_and_deletes_round_trip() {
        let store = InMemory::new();
        let dir = std::env::temp_dir().join(format!("ed-s3-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("in.sql");
        let dst = dir.join("out.sql");
        std::fs::write(&src, "CREATE TABLE t (id int);").unwrap();

        upload_file(&store, &src, "p/public/in.sql", |_| {}, &Default::default())
            .await
            .unwrap();
        let listed = list(&store, "p/public").await.unwrap();
        download_file(&store, "p/public/in.sql", &dst, |_| {}, &Default::default())
            .await
            .unwrap();
        delete(&store, "p/public/in.sql").await.unwrap();

        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].key, "p/public/in.sql");
        assert_eq!(
            std::fs::read_to_string(&dst).unwrap(),
            "CREATE TABLE t (id int);"
        );
        assert!(list(&store, "p").await.unwrap().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn failed_download_leaves_no_partial_file() {
        let store = InMemory::new();
        let dst = std::env::temp_dir().join(format!("ed-s3-miss-{}.sql", uuid::Uuid::new_v4()));
        assert!(
            download_file(&store, "missing.sql", &dst, |_| {}, &Default::default())
                .await
                .is_err()
        );
        assert!(!dst.exists());
    }

    #[tokio::test]
    async fn failed_or_cancelled_download_preserves_an_existing_destination() {
        let store = InMemory::new();
        let dst = std::env::temp_dir().join(format!("ed-s3-existing-{}", uuid::Uuid::new_v4()));
        std::fs::write(&dst, "original").unwrap();
        let cancelled = crate::backup_cancellation::BackupCancellation::default();
        assert!(cancelled.cancel());
        assert!(!download_file(&store, "missing", &dst, |_| {}, &cancelled)
            .await
            .unwrap());
        assert_eq!(std::fs::read_to_string(&dst).unwrap(), "original");
        assert!(
            download_file(&store, "missing", &dst, |_| {}, &Default::default())
                .await
                .is_err()
        );
        assert_eq!(std::fs::read_to_string(&dst).unwrap(), "original");
        store
            .put(&ObjectPath::from("available"), vec![1].into())
            .await
            .unwrap();
        assert!(
            download_file(&store, "available", &dst, |_| {}, &Default::default())
                .await
                .is_err()
        );
        assert_eq!(std::fs::read_to_string(&dst).unwrap(), "original");
        std::fs::remove_file(dst).unwrap();
    }

    #[tokio::test]
    async fn empty_files_can_be_uploaded() {
        let store = InMemory::new();
        let src = std::env::temp_dir().join(format!("ed-s3-empty-{}", uuid::Uuid::new_v4()));
        std::fs::write(&src, []).unwrap();
        assert!(
            upload_file(&store, &src, "empty", |_| {}, &Default::default())
                .await
                .unwrap()
        );
        assert_eq!(
            store
                .get(&ObjectPath::from("empty"))
                .await
                .unwrap()
                .meta
                .size,
            0
        );
        std::fs::remove_file(src).unwrap();
    }

    #[tokio::test]
    #[ignore = "requires a disposable S3-compatible bucket configured by TOOLSQL_TEST_S3_* variables"]
    async fn s3_multipart_cancellation_and_empty_file() {
        let endpoint = std::env::var("TOOLSQL_TEST_S3_ENDPOINT").unwrap();
        let access = std::env::var("TOOLSQL_TEST_S3_ACCESS_KEY").unwrap();
        let secret = std::env::var("TOOLSQL_TEST_S3_SECRET_KEY").unwrap();
        let store = AmazonS3Builder::new()
            .with_region("us-east-1")
            .with_bucket_name("review-bucket")
            .with_endpoint(endpoint)
            .with_allow_http(true)
            .with_access_key_id(access)
            .with_secret_access_key(secret)
            .build()
            .unwrap();
        let dir = std::env::temp_dir().join(format!("ed-s3-live-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("input");
        let dst = dir.join("output");
        let prefix = uuid::Uuid::new_v4().to_string();
        let cancelled_key = format!("{prefix}/cancelled");
        let completed_key = format!("{prefix}/completed");
        let empty_key = format!("{prefix}/empty");
        std::fs::write(&src, vec![42u8; CHUNK_BYTES + 1]).unwrap();
        let cancel_upload = crate::backup_cancellation::BackupCancellation::default();
        assert!(!upload_file(
            &store,
            &src,
            &cancelled_key,
            |_| {
                cancel_upload.cancel();
            },
            &cancel_upload
        )
        .await
        .unwrap());
        assert!(store.get(&ObjectPath::from(cancelled_key)).await.is_err());
        assert!(
            upload_file(&store, &src, &completed_key, |_| {}, &Default::default())
                .await
                .unwrap()
        );
        let cancel_download = crate::backup_cancellation::BackupCancellation::default();
        assert!(!download_file(
            &store,
            &completed_key,
            &dst,
            |_| {
                cancel_download.cancel();
            },
            &cancel_download
        )
        .await
        .unwrap());
        assert!(!dst.exists());
        std::fs::write(&src, []).unwrap();
        assert!(
            upload_file(&store, &src, &empty_key, |_| {}, &Default::default())
                .await
                .unwrap()
        );
        assert_eq!(
            store
                .get(&ObjectPath::from(empty_key.as_str()))
                .await
                .unwrap()
                .meta
                .size,
            0
        );
        delete(&store, &completed_key).await.unwrap();
        delete(&store, &empty_key).await.unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn cancelled_upload_does_not_publish_and_cancelled_download_is_removed() {
        let store = InMemory::new();
        let dir = std::env::temp_dir().join(format!("ed-s3-cancel-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("in.sql");
        let dst = dir.join("out.sql");
        std::fs::write(&src, vec![42u8; CHUNK_BYTES + 1]).unwrap();
        let cancel_upload = crate::backup_cancellation::BackupCancellation::default();
        let uploaded = upload_file(
            &store,
            &src,
            "cancelled",
            |_| {
                cancel_upload.cancel();
            },
            &cancel_upload,
        )
        .await
        .unwrap();
        assert!(!uploaded);
        assert!(store.get(&ObjectPath::from("cancelled")).await.is_err());
        upload_file(&store, &src, "complete", |_| {}, &Default::default())
            .await
            .unwrap();
        let cancel_download = crate::backup_cancellation::BackupCancellation::default();
        let downloaded = download_file(
            &store,
            "complete",
            &dst,
            |_| {
                cancel_download.cancel();
            },
            &cancel_download,
        )
        .await
        .unwrap();
        assert!(!downloaded);
        assert!(!dst.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn percent_is_clamped() {
        assert_eq!(percent(0, 10), 0);
        assert_eq!(percent(5, 10), 50);
        assert_eq!(percent(20, 10), 100);
    }
}
