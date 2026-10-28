//! Keychain references and crash-safe configuration updates.

use std::cell::{Cell, RefCell};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use crate::error::AppError;

const PREFIX: &str = "KEYCHAIN_REF:";
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

pub fn lock_config() -> Result<MutexGuard<'static, ()>, AppError> {
    CONFIG_LOCK
        .lock()
        .map_err(|_| AppError::new("Configuration lock is unavailable"))
}

pub fn is_reference(value: &str) -> bool {
    value
        .strip_prefix(PREFIX)
        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
}

pub fn read(value: &str) -> Result<String, AppError> {
    let id = value
        .strip_prefix(PREFIX)
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        .ok_or_else(|| AppError::new("Invalid credential reference"))?;
    keyring::Entry::new("easydatabase", &format!("credential:{id}"))
        .and_then(|entry| entry.get_password())
        .map_err(|_| AppError::new("Cannot read credential from the system keychain"))
}

pub fn store(value: &str) -> Result<String, AppError> {
    let id = uuid::Uuid::new_v4();
    keyring::Entry::new("easydatabase", &format!("credential:{id}"))
        .and_then(|entry| entry.set_password(value))
        .map_err(|_| AppError::new("Cannot store credential in the system keychain; the existing settings were not changed"))?;
    Ok(format!("{PREFIX}{id}"))
}

pub struct StagedCredentials {
    references: RefCell<Vec<String>>,
    committed: Cell<bool>,
}

impl StagedCredentials {
    pub fn new() -> Self {
        Self {
            references: RefCell::new(Vec::new()),
            committed: Cell::new(false),
        }
    }

    pub fn store(&self, value: &str) -> Result<String, AppError> {
        let reference = store(value)?;
        self.references.borrow_mut().push(reference.clone());
        Ok(reference)
    }

    pub fn commit(&self) {
        self.committed.set(true);
    }
}

impl Drop for StagedCredentials {
    fn drop(&mut self) {
        if !self.committed.get() && delete_obsolete(self.references.get_mut(), &[]).is_err() {
            eprintln!("Could not remove temporary credentials from the system keychain");
        }
    }
}

pub fn delete_obsolete(old: &[String], current: &[String]) -> Result<(), AppError> {
    for reference in old
        .iter()
        .filter(|value| is_reference(value) && !current.contains(value))
    {
        let id = reference
            .strip_prefix(PREFIX)
            .ok_or_else(|| AppError::new("Invalid credential reference"))?;
        if uuid::Uuid::parse_str(id).is_err() {
            return Err(AppError::new("Invalid credential reference"));
        }
        let result = keyring::Entry::new("easydatabase", &format!("credential:{id}"))
            .and_then(|entry| entry.delete_credential());
        if !matches!(result, Ok(()) | Err(keyring::Error::NoEntry)) {
            return Err(AppError::new(
                "Configuration was saved, but an old keychain credential could not be removed",
            ));
        }
    }
    Ok(())
}

pub fn delete_legacy(account: &str) -> Result<(), AppError> {
    let result =
        keyring::Entry::new("easydatabase", account).and_then(|entry| entry.delete_credential());
    if matches!(result, Ok(()) | Err(keyring::Error::NoEntry)) {
        Ok(())
    } else {
        Err(AppError::new(
            "Configuration was saved, but an old keychain credential could not be removed",
        ))
    }
}

/// A new keychain entry is written before replacing the configuration. If the
/// replace fails, the old file and its keychain references remain usable.
pub fn write_config(path: &Path, contents: &str) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new("Invalid configuration path"))?;
    let temporary = parent.join(format!(".easydatabase-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        file.write_all(contents.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temporary, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.map_err(|e| AppError::new(format!("Cannot save configuration: {e}")))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn replacement_failure_preserves_existing_contents() {
        let dir = std::env::temp_dir().join(format!("ed-credentials-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("config");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("existing"), "old").unwrap();
        assert!(write_config(&target, "new").is_err());
        assert_eq!(fs::read_to_string(target.join("existing")).unwrap(), "old");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[ignore = "requires an available system keychain and creates a temporary test credential"]
    fn system_keychain_round_trip() {
        let value = format!("test-only-{}", uuid::Uuid::new_v4());
        let reference = store(&value).unwrap();
        let actual = read(&reference);
        let cleanup = delete_obsolete(std::slice::from_ref(&reference), &[]);
        assert_eq!(actual.unwrap(), value);
        cleanup.unwrap();
    }
}
