use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::agent_actions::change_set::{StoredChangeSet, CHANGE_SET_TTL};
use crate::drivers::Driver;
use crate::error::AppError;
use crate::model::ConnectionMeta;

pub struct ConnectionHandle {
    pub meta: ConnectionMeta,
    pub driver: Arc<dyn Driver>,
    pub read_only: bool,
    #[allow(dead_code)]
    pub ssh_tunnel: Option<crate::db::ssh::SshTunnelHandle>,
}

#[derive(Clone)]
pub struct AppState {
    pub connections: Arc<Mutex<HashMap<String, ConnectionHandle>>>,
    /// Cancel flags of running export jobs, keyed by job id.
    export_jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    backup_jobs: Arc<Mutex<HashMap<String, Arc<crate::backup_cancellation::BackupCancellation>>>>,
    transfer_jobs: Arc<Mutex<HashMap<String, Arc<crate::backup_cancellation::BackupCancellation>>>>,
    restore_jobs:
        Arc<Mutex<HashMap<String, Arc<crate::restore_cancellation::RestoreCancellation>>>>,
    /// Previewed agent change sets awaiting approval, keyed by single-use token.
    change_sets: Arc<Mutex<HashMap<String, StoredChangeSet>>>,
    pub(crate) query_cancellations: crate::query_cancellation::QueryCancellations,
    pub(crate) agent_cancellations: crate::query_cancellation::QueryCancellations,
    pub(crate) mcp_approvals: Arc<crate::mcp::approval::Approvals>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            connections: Arc::new(Mutex::new(HashMap::new())),
            export_jobs: Arc::new(Mutex::new(HashMap::new())),
            backup_jobs: Arc::new(Mutex::new(HashMap::new())),
            transfer_jobs: Arc::new(Mutex::new(HashMap::new())),
            restore_jobs: Arc::new(Mutex::new(HashMap::new())),
            change_sets: Arc::new(Mutex::new(HashMap::new())),
            query_cancellations: crate::query_cancellation::QueryCancellations::default(),
            agent_cancellations: crate::query_cancellation::QueryCancellations::default(),
            mcp_approvals: Arc::new(crate::mcp::approval::Approvals::default()),
        }
    }
    /// Lock, clone the Arc out, drop the guard — never hold the lock across .await.
    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub fn driver(&self, conn_id: &str) -> Result<Arc<dyn Driver>, AppError> {
        let conns = self.connections.lock().expect("mutex poisoned");
        conns
            .get(conn_id)
            .map(|h| h.driver.clone())
            .ok_or_else(|| AppError::new("Connection not found"))
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn connection_target(
        &self,
        conn_id: &str,
    ) -> Result<(ConnectionMeta, Arc<dyn Driver>), AppError> {
        let conns = self.connections.lock().expect("mutex poisoned");
        let handle = conns
            .get(conn_id)
            .ok_or_else(|| AppError::new("Connection not found"))?;
        Ok((handle.meta.clone(), handle.driver.clone()))
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub fn is_read_only(&self, conn_id: &str) -> bool {
        let conns = self.connections.lock().expect("mutex poisoned");
        conns.get(conn_id).map(|h| h.read_only).unwrap_or(false)
    }

    pub(crate) fn connection_read_only(&self, conn_id: &str) -> Result<Option<bool>, AppError> {
        let connections = self
            .connections
            .lock()
            .map_err(|_| AppError::new("Connections mutex poisoned"))?;
        Ok(connections.get(conn_id).map(|handle| handle.read_only))
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub fn db_type(&self, conn_id: &str) -> Result<String, AppError> {
        let conns = self.connections.lock().expect("mutex poisoned");
        conns
            .get(conn_id)
            .map(|h| h.meta.db_type.clone())
            .ok_or_else(|| AppError::new("Connection not found"))
    }

    pub(crate) fn disconnect_if_driver(
        &self,
        conn_id: &str,
        expected: &Arc<dyn Driver>,
    ) -> Result<(), AppError> {
        let mut connections = self
            .connections
            .lock()
            .map_err(|_| AppError::new("Connections mutex poisoned"))?;
        let current = connections
            .get(conn_id)
            .ok_or_else(|| AppError::new("Connection not found"))?;
        if !Arc::ptr_eq(&current.driver, expected) {
            return Err(AppError::new(
                "Connection changed while awaiting MCP authorization",
            ));
        }
        connections.remove(conn_id);
        Ok(())
    }

    /// Register a running export and return its cancel flag; `None` if the id is taken.
    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub fn register_export(&self, job_id: &str) -> Option<Arc<AtomicBool>> {
        let mut jobs = self.export_jobs.lock().expect("mutex poisoned");
        if jobs.contains_key(job_id) {
            return None;
        }
        let flag = Arc::new(AtomicBool::new(false));
        jobs.insert(job_id.to_string(), flag.clone());
        Some(flag)
    }

    /// Request cancellation; `false` when the job is unknown or already finished.
    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub fn cancel_export(&self, job_id: &str) -> bool {
        let jobs = self.export_jobs.lock().expect("mutex poisoned");
        jobs.get(job_id)
            .map(|flag| flag.store(true, Ordering::Relaxed))
            .is_some()
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub fn finish_export(&self, job_id: &str) {
        let mut jobs = self.export_jobs.lock().expect("mutex poisoned");
        jobs.remove(job_id);
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn register_backup(
        &self,
        job_id: &str,
    ) -> Arc<crate::backup_cancellation::BackupCancellation> {
        let cancel = Arc::new(crate::backup_cancellation::BackupCancellation::default());
        self.backup_jobs
            .lock()
            .expect("mutex poisoned")
            .insert(job_id.to_owned(), cancel.clone());
        cancel
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn cancel_backup(&self, job_id: &str) -> bool {
        self.backup_jobs
            .lock()
            .expect("mutex poisoned")
            .get(job_id)
            .is_some_and(|job| job.cancel())
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn finish_backup(&self, job_id: &str) {
        self.backup_jobs
            .lock()
            .expect("mutex poisoned")
            .remove(job_id);
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn register_transfer(
        &self,
        job_id: &str,
    ) -> Arc<crate::backup_cancellation::BackupCancellation> {
        let cancel = Arc::new(crate::backup_cancellation::BackupCancellation::default());
        self.transfer_jobs
            .lock()
            .expect("mutex poisoned")
            .insert(job_id.to_owned(), cancel.clone());
        cancel
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn cancel_transfer(&self, job_id: &str) -> bool {
        self.transfer_jobs
            .lock()
            .expect("mutex poisoned")
            .get(job_id)
            .is_some_and(|job| job.cancel())
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn finish_transfer(&self, job_id: &str) {
        self.transfer_jobs
            .lock()
            .expect("mutex poisoned")
            .remove(job_id);
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn register_restore(
        &self,
        job_id: &str,
    ) -> Arc<crate::restore_cancellation::RestoreCancellation> {
        let cancel = Arc::new(crate::restore_cancellation::RestoreCancellation::default());
        self.restore_jobs
            .lock()
            .expect("mutex poisoned")
            .insert(job_id.to_owned(), cancel.clone());
        cancel
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn cancel_restore(&self, job_id: &str) -> bool {
        self.restore_jobs
            .lock()
            .expect("mutex poisoned")
            .get(job_id)
            .is_some_and(|job| job.cancel())
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    pub(crate) fn finish_restore(&self, job_id: &str) {
        self.restore_jobs
            .lock()
            .expect("mutex poisoned")
            .remove(job_id);
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    /// Keep a previewed change set under `token`; expired ones are dropped on the way.
    pub fn store_change_set(&self, token: String, set: StoredChangeSet) {
        let mut sets = self.change_sets.lock().expect("mutex poisoned");
        sets.retain(|_, s| s.created.elapsed() < CHANGE_SET_TTL);
        sets.insert(token, set);
    }

    #[allow(clippy::expect_used)] // mutex poisoning means a panic already happened
    /// Remove and return the change set: a token can be applied at most once.
    pub fn take_change_set(&self, token: &str) -> Option<StoredChangeSet> {
        let mut sets = self.change_sets.lock().expect("mutex poisoned");
        sets.remove(token)
            .filter(|s| s.created.elapsed() < CHANGE_SET_TTL)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn stored(conn: &str) -> StoredChangeSet {
        StoredChangeSet {
            conn_id: conn.into(),
            table: "t".into(),
            namespace: None,
            pk_column: "id".into(),
            rows: Vec::new(),
            created: Instant::now(),
        }
    }

    #[test]
    fn a_change_set_token_can_be_taken_only_once() {
        let state = AppState::new();
        state.store_change_set("tok".into(), stored("A"));
        assert_eq!(
            state.take_change_set("tok").map(|s| s.conn_id),
            Some("A".to_string())
        );
        assert!(state.take_change_set("tok").is_none());
        assert!(state.take_change_set("never-issued").is_none());
    }

    #[test]
    fn transfer_cancellation_is_scoped_and_rejected_after_finalization() {
        let state = AppState::new();
        let backup = state.register_backup("backup");
        let transfer = state.register_transfer("transfer");
        assert!(!state.cancel_transfer("backup"));
        assert!(!state.cancel_backup("transfer"));
        assert!(state.cancel_transfer("transfer"));
        assert!(transfer.is_cancelled());
        assert!(!backup.is_cancelled());
        state.finish_transfer("transfer");
        assert!(!state.cancel_transfer("transfer"));
        let completed = state.register_transfer("finishing");
        assert!(completed.begin_publish());
        assert!(!state.cancel_transfer("finishing"));
    }

    #[tokio::test]
    async fn mcp_connection_status_and_disconnect_are_bound_to_the_current_driver() {
        use crate::drivers::postgres::PostgresDriver;
        use std::{collections::HashMap, sync::RwLock};
        let state = AppState::new();
        let driver = || -> Arc<dyn Driver> {
            Arc::new(PostgresDriver {
                pool: sqlx::PgPool::connect_lazy("postgres://u@localhost/db").unwrap(),
                schema: RwLock::new("public".into()),
                type_cache: RwLock::new(HashMap::new()),
            })
        };
        let original = driver();
        let replacement = driver();
        assert_eq!(state.connection_read_only("c").unwrap(), None);
        state.connections.lock().unwrap().insert(
            "c".into(),
            ConnectionHandle {
                meta: ConnectionMeta {
                    id: "c".into(),
                    name: "test".into(),
                    db_type: "postgres".into(),
                },
                driver: original.clone(),
                read_only: true,
                ssh_tunnel: None,
            },
        );
        assert_eq!(state.connection_read_only("c").unwrap(), Some(true));
        state
            .connections
            .lock()
            .unwrap()
            .get_mut("c")
            .unwrap()
            .driver = replacement.clone();
        assert!(state.disconnect_if_driver("c", &original).is_err());
        assert_eq!(state.connection_read_only("c").unwrap(), Some(true));
        state.disconnect_if_driver("c", &replacement).unwrap();
        assert_eq!(state.connection_read_only("c").unwrap(), None);
    }
}
