//! Move files between the local disk and an S3 bucket via `object_store`.

use std::path::Path;
use std::sync::{Arc, Mutex};

use futures_util::{StreamExt, TryStreamExt};
use object_store::aws::AmazonS3Builder;
use object_store::path::Path as ObjectPath;
use object_store::{ObjectStore, WriteMultipart};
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
) -> Result<(), AppError> {
    let mut file = tokio::fs::File::open(local).await.map_err(err)?;
    let total = file.metadata().await.map_err(err)?.len().max(1);
    let upload = store
        .put_multipart(&ObjectPath::from(key))
        .await
        .map_err(err)?;
    let mut writer = WriteMultipart::new_with_chunk_size(upload, CHUNK_BYTES);
    let mut buf = vec![0u8; CHUNK_BYTES];
    let mut sent: u64 = 0;
    loop {
        let n = match file.read(&mut buf).await {
            Ok(n) => n,
            Err(e) => {
                // Best effort: the local read failure is the error worth reporting.
                let _ = writer.abort().await;
                return Err(err(e));
            }
        };
        if n == 0 {
            break;
        }
        writer
            .wait_for_capacity(MAX_IN_FLIGHT_PARTS)
            .await
            .map_err(err)?;
        writer.write(&buf[..n]);
        sent += n as u64;
        on_progress(percent(sent, total));
    }
    writer.finish().await.map_err(err)?;
    Ok(())
}

/// Stream `key` into `local`; removes the partial file on failure.
pub async fn download_file(
    store: &dyn ObjectStore,
    key: &str,
    local: &Path,
    on_progress: impl Fn(u32),
) -> Result<(), AppError> {
    let result = async {
        let got = store.get(&ObjectPath::from(key)).await.map_err(err)?;
        let total = got.meta.size.max(1);
        let mut stream = got.into_stream();
        let mut file = tokio::fs::File::create(local).await.map_err(err)?;
        let mut received: u64 = 0;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(err)?;
            file.write_all(&chunk).await.map_err(err)?;
            received += chunk.len() as u64;
            on_progress(percent(received, total));
        }
        file.flush().await.map_err(err)
    }
    .await;
    if result.is_err() {
        // Best effort cleanup; the download error is what gets reported.
        let _ = tokio::fs::remove_file(local).await;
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

    #[tokio::test]
    async fn uploads_lists_downloads_and_deletes_round_trip() {
        let store = InMemory::new();
        let dir = std::env::temp_dir().join(format!("ed-s3-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("in.sql");
        let dst = dir.join("out.sql");
        std::fs::write(&src, "CREATE TABLE t (id int);").unwrap();

        upload_file(&store, &src, "p/public/in.sql", |_| {})
            .await
            .unwrap();
        let listed = list(&store, "p/public").await.unwrap();
        download_file(&store, "p/public/in.sql", &dst, |_| {})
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
        assert!(download_file(&store, "missing.sql", &dst, |_| {})
            .await
            .is_err());
        assert!(!dst.exists());
    }

    #[test]
    fn percent_is_clamped() {
        assert_eq!(percent(0, 10), 0);
        assert_eq!(percent(5, 10), 50);
        assert_eq!(percent(20, 10), 100);
    }
}
