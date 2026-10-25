//! S3 destination for backups/checkpoints. Backups are still produced and restored as
//! local files; this module only moves a finished file to/from a bucket.

pub mod aws_credentials;
pub mod s3;

use std::path::{Path, PathBuf};

use crate::error::AppError;

const MAX_SEGMENT_CHARS: usize = 255;

/// `<prefix>/<namespace>/<file_name>` with empty prefix dropped and no `..`/`/` smuggling.
pub fn object_key(prefix: &str, namespace: &str, file_name: &str) -> Result<String, AppError> {
    validate_segment(namespace, "namespace")?;
    validate_segment(file_name, "file name")?;
    let prefix = normalized_prefix(prefix);
    Ok(if prefix.is_empty() {
        format!("{namespace}/{file_name}")
    } else {
        format!("{prefix}/{namespace}/{file_name}")
    })
}

/// The configured prefix without surrounding slashes/whitespace.
#[must_use]
pub fn normalized_prefix(prefix: &str) -> &str {
    prefix.trim().trim_matches('/')
}

/// Keys sent back by the frontend must stay under the configured prefix.
pub fn ensure_under_prefix(prefix: &str, key: &str) -> Result<(), AppError> {
    let prefix = normalized_prefix(prefix);
    let is_inside = !key.split('/').any(|s| s == "..")
        && (prefix.is_empty() || key.starts_with(&format!("{prefix}/")));
    if is_inside {
        Ok(())
    } else {
        Err(AppError::new("S3 key is outside the configured prefix"))
    }
}

/// An object referenced by a user-typed link: `s3://bucket/key`, or a bare key in the
/// configured bucket. `bucket` is `None` for a bare key.
#[derive(Debug, Clone, PartialEq)]
pub struct S3Link {
    pub bucket: Option<String>,
    pub key: String,
}

pub fn parse_s3_link(link: &str) -> Result<S3Link, AppError> {
    let link = link.trim();
    let (bucket, key) = match link.strip_prefix("s3://") {
        Some(rest) => {
            let (bucket, key) = rest.split_once('/').unwrap_or((rest, ""));
            if bucket.is_empty() {
                return Err(AppError::new("S3 link is missing a bucket name"));
            }
            (Some(bucket.to_string()), key)
        }
        None => (None, link.trim_start_matches('/')),
    };
    Ok(S3Link {
        bucket,
        key: validate_object_key(key)?.to_string(),
    })
}

/// A key we only read from: non-empty, a file (not a folder), no `..` segments.
pub fn validate_object_key(key: &str) -> Result<&str, AppError> {
    let is_valid = !key.is_empty() && !key.ends_with('/') && !key.split('/').any(|s| s == "..");
    if is_valid {
        Ok(key)
    } else {
        Err(AppError::new("Invalid S3 object key"))
    }
}

fn validate_segment(value: &str, what: &str) -> Result<(), AppError> {
    let is_valid = !value.is_empty()
        && value.chars().count() <= MAX_SEGMENT_CHARS
        && value != "."
        && value != ".."
        && !value.contains(['/', '\\', '\0']);
    if is_valid {
        Ok(())
    } else {
        Err(AppError::new(format!("Invalid S3 {what}")))
    }
}

/// `<cache dir>/easydatabase/s3-staging`: temp home for files moving to/from S3.
pub fn staging_root() -> Result<PathBuf, AppError> {
    Ok(dirs::cache_dir()
        .ok_or_else(|| AppError::new("Cannot determine cache directory"))?
        .join("easydatabase")
        .join("s3-staging"))
}

/// A fresh staging path keeping `file_name`'s extension, unique per call.
pub fn staging_path(root: &Path, file_name: &str) -> Result<PathBuf, AppError> {
    validate_segment(file_name, "file name")?;
    Ok(root.join(format!("{}_{file_name}", uuid::Uuid::new_v4())))
}

/// Only files directly inside `root` may be discarded.
pub fn ensure_in_staging(root: &Path, path: &Path) -> Result<(), AppError> {
    let is_inside =
        path.parent() == Some(root) && path.file_name().is_some_and(|n| n != ".." && n != ".");
    if is_inside {
        Ok(())
    } else {
        Err(AppError::new("Path is not a staging file"))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn builds_keys_with_and_without_prefix() {
        assert_eq!(object_key("", "public", "a.sql").unwrap(), "public/a.sql");
        assert_eq!(
            object_key("/team/db/", "public", "a.sql").unwrap(),
            "team/db/public/a.sql"
        );
    }

    #[test]
    fn rejects_traversal_in_key_segments() {
        assert!(object_key("p", "..", "a.sql").is_err());
        assert!(object_key("p", "public", "../a.sql").is_err());
        assert!(object_key("p", "public", "").is_err());
        assert!(object_key("p", "a/b", "a.sql").is_err());
    }

    #[test]
    fn keys_must_stay_under_prefix() {
        assert!(ensure_under_prefix("/p/", "p/public/a.sql").is_ok());
        assert!(ensure_under_prefix("", "public/a.sql").is_ok());
        assert!(ensure_under_prefix("p", "other/a.sql").is_err());
        assert!(ensure_under_prefix("p", "pp/a.sql").is_err());
        assert!(ensure_under_prefix("p", "p/../x.sql").is_err());
    }

    #[test]
    fn parses_s3_links() {
        let full = parse_s3_link(" s3://team-bucket/backups/public/v1.sql ").unwrap();
        assert_eq!(full.bucket.as_deref(), Some("team-bucket"));
        assert_eq!(full.key, "backups/public/v1.sql");
        let bare = parse_s3_link("/p/public/v1.sql").unwrap();
        assert_eq!(
            bare,
            S3Link {
                bucket: None,
                key: "p/public/v1.sql".into()
            }
        );
        assert!(parse_s3_link("s3://").is_err());
        assert!(parse_s3_link("s3://bucket").is_err());
        assert!(parse_s3_link("s3://bucket/dir/").is_err());
        assert!(parse_s3_link("s3://bucket/a/../b.sql").is_err());
        assert!(parse_s3_link("").is_err());
    }

    #[test]
    fn staging_paths_stay_in_root() {
        let root = PathBuf::from("/cache/s3-staging");
        let p = staging_path(&root, "a.sql").unwrap();
        assert!(p.to_string_lossy().ends_with("_a.sql"));
        assert!(ensure_in_staging(&root, &p).is_ok());
        assert!(ensure_in_staging(&root, Path::new("/etc/passwd")).is_err());
        assert!(ensure_in_staging(&root, &root.join("x").join("y")).is_err());
    }
}
