//! Single-use, bounded approval requests for MCP operations.
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{State, WebviewWindow};
use tokio::sync::oneshot;

use crate::{error::AppError, state::AppState};

const MAX_PENDING: usize = 8;
const MAX_REQUEST_BYTES: usize = 32 * 1024;
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Serialize)]
pub struct ApprovalRequest {
    id: String,
    tool: String,
    connection_name: String,
    engine: String,
    arguments: Value,
}

struct Pending {
    request: ApprovalRequest,
    reply: oneshot::Sender<bool>,
}

#[derive(Default)]
pub struct Approvals {
    pending: Mutex<BTreeMap<String, Pending>>,
}

struct PendingGuard<'a> {
    approvals: &'a Approvals,
    id: String,
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        match self.approvals.pending.lock() {
            Ok(mut pending) => {
                pending.remove(&self.id);
            }
            Err(error) => eprintln!("Failed to remove MCP approval request: {error}"),
        }
    }
}

impl Approvals {
    #[cfg(test)]
    #[allow(clippy::expect_used)]
    pub(crate) fn test_pending_ids(&self) -> Vec<String> {
        self.list()
            .expect("approval list")
            .into_iter()
            .map(|request| request.id)
            .collect()
    }

    #[cfg(test)]
    #[allow(clippy::expect_used)]
    pub(crate) fn test_resolve(&self, id: &str, approved: bool) {
        self.resolve(id, approved).expect("resolve approval");
    }
    pub async fn request(
        &self,
        tool: &str,
        connection_name: &str,
        engine: &str,
        arguments: Value,
    ) -> Result<bool, String> {
        self.request_with_timeout(tool, connection_name, engine, arguments, APPROVAL_TIMEOUT)
            .await
    }

    async fn request_with_timeout(
        &self,
        tool: &str,
        connection_name: &str,
        engine: &str,
        arguments: Value,
        timeout: Duration,
    ) -> Result<bool, String> {
        let encoded = serde_json::to_vec(&arguments).map_err(|e| e.to_string())?;
        if encoded.len() > MAX_REQUEST_BYTES {
            return Err("MCP request is too large to review safely".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let (reply, receiver) = oneshot::channel();
        {
            let mut pending = self.pending.lock().map_err(|e| e.to_string())?;
            if pending.len() >= MAX_PENDING {
                return Err("Too many pending MCP approval requests".into());
            }
            pending.insert(
                id.clone(),
                Pending {
                    request: ApprovalRequest {
                        id: id.clone(),
                        tool: tool.to_owned(),
                        connection_name: connection_name.to_owned(),
                        engine: engine.to_owned(),
                        arguments,
                    },
                    reply,
                },
            );
        }
        let _guard = PendingGuard {
            approvals: self,
            id,
        };
        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(approved)) => Ok(approved),
            Ok(Err(_)) => Err("MCP approval was cancelled".into()),
            Err(_) => Err("MCP approval timed out".into()),
        }
    }

    fn list(&self) -> Result<Vec<ApprovalRequest>, AppError> {
        let pending = self
            .pending
            .lock()
            .map_err(|e| AppError::new(e.to_string()))?;
        Ok(pending
            .values()
            .map(|entry| entry.request.clone())
            .collect())
    }

    fn resolve(&self, id: &str, approved: bool) -> Result<(), AppError> {
        let entry = self
            .pending
            .lock()
            .map_err(|e| AppError::new(e.to_string()))?
            .remove(id)
            .ok_or_else(|| AppError::new("MCP approval no longer exists"))?;
        entry
            .reply
            .send(approved)
            .map_err(|_| AppError::new("MCP approval has expired"))
    }
}

fn require_main_window(window: &WebviewWindow) -> Result<(), AppError> {
    if window.label() != "main" {
        return Err(AppError::new(
            "MCP approvals are only available in the main window",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn list_mcp_approvals(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Vec<ApprovalRequest>, AppError> {
    require_main_window(&window)?;
    state.mcp_approvals.list()
}

#[tauri::command]
pub async fn resolve_mcp_approval(
    window: WebviewWindow,
    state: State<'_, AppState>,
    id: String,
    approved: bool,
) -> Result<(), AppError> {
    require_main_window(&window)?;
    state.mcp_approvals.resolve(&id, approved)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[tokio::test]
    async fn approvals_are_single_use_and_rejection_is_respected() {
        let approvals = Arc::new(Approvals::default());
        let request = {
            let approvals = approvals.clone();
            tokio::spawn(async move {
                approvals
                    .request(
                        "delete_row",
                        "test",
                        "postgres",
                        serde_json::json!({"table":"users"}),
                    )
                    .await
            })
        };
        tokio::task::yield_now().await;
        let id = approvals.list().unwrap()[0].id.clone();
        approvals.resolve(&id, false).unwrap();
        assert!(!request.await.unwrap().unwrap());
        assert!(approvals.resolve(&id, true).is_err());
        assert!(approvals.list().unwrap().is_empty());
    }

    #[tokio::test]
    async fn dropped_requests_are_removed_and_oversized_requests_are_rejected() {
        let approvals = Arc::new(Approvals::default());
        assert!(approvals
            .request(
                "delete_row",
                "test",
                "postgres",
                serde_json::json!("x".repeat(MAX_REQUEST_BYTES))
            )
            .await
            .is_err());
        let request = {
            let approvals = approvals.clone();
            tokio::spawn(async move {
                approvals
                    .request("delete_row", "test", "postgres", Value::Null)
                    .await
            })
        };
        tokio::task::yield_now().await;
        assert_eq!(approvals.list().unwrap().len(), 1);
        request.abort();
        let _ = request.await;
        assert!(approvals.list().unwrap().is_empty());
    }

    #[tokio::test]
    async fn approval_succeeds_once_and_timeout_removes_request() {
        let approvals = Arc::new(Approvals::default());
        let request = {
            let approvals = approvals.clone();
            tokio::spawn(async move {
                approvals
                    .request("delete_row", "test", "postgres", Value::Null)
                    .await
            })
        };
        tokio::task::yield_now().await;
        let id = approvals.list().unwrap()[0].id.clone();
        approvals.resolve(&id, true).unwrap();
        assert!(request.await.unwrap().unwrap());
        assert!(approvals.resolve(&id, true).is_err());
        assert!(approvals
            .request_with_timeout(
                "delete_row",
                "test",
                "postgres",
                Value::Null,
                Duration::ZERO
            )
            .await
            .is_err());
        assert!(approvals.list().unwrap().is_empty());
    }

    #[tokio::test]
    async fn pending_requests_are_bounded() {
        let approvals = Arc::new(Approvals::default());
        let mut tasks = Vec::new();
        for _ in 0..MAX_PENDING {
            let approvals = approvals.clone();
            tasks.push(tokio::spawn(async move {
                approvals
                    .request("delete_row", "test", "postgres", Value::Null)
                    .await
            }));
        }
        for _ in 0..MAX_PENDING {
            tokio::task::yield_now().await;
        }
        assert_eq!(approvals.list().unwrap().len(), MAX_PENDING);
        assert!(approvals
            .request("delete_row", "test", "postgres", Value::Null)
            .await
            .is_err());
        for task in tasks {
            task.abort();
            let _ = task.await;
        }
        assert!(approvals.list().unwrap().is_empty());
    }
}
