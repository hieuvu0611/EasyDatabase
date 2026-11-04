//! Resolve MCP request targets and keep the authorization context stable.

use std::sync::Arc;

use serde_json::Value;

use super::access::{self, AccessMode, AccessSettings, AccessTarget, Capability};
use crate::drivers::Driver;
use crate::model::ConnectionConfig;
use crate::state::AppState;

#[derive(Clone)]
struct BoundTarget {
    access: AccessTarget,
    driver: Option<Arc<dyn Driver>>,
    namespace: Option<String>,
    saved_config: Option<Value>,
}

pub(crate) struct RequestContext {
    pub mode: AccessMode,
    permissions: AccessSettings,
    read_only: bool,
    filter_mode: String,
    allowed_connections: Vec<String>,
    allowed_groups: Vec<String>,
    blacklist: Vec<String>,
    needs_write_driver: bool,
    targets: Vec<BoundTarget>,
}

fn saved_connection<'a>(
    saved: &'a [ConnectionConfig],
    id: &str,
) -> Result<&'a ConnectionConfig, String> {
    if let Some(connection) = saved.iter().find(|connection| connection.id == id) {
        return Ok(connection);
    }
    let mut matches = saved
        .iter()
        .filter(|connection| connection.name.eq_ignore_ascii_case(id));
    let first = matches.next().ok_or("Saved connection not found")?;
    if matches.next().is_some() {
        return Err("Saved connection name is ambiguous; use its ID".into());
    }
    Ok(first)
}

/// Normalize a saved connection name before evaluation, approval and execution.
pub(crate) async fn normalize_args(name: &str, args: &mut Value) -> Result<(), String> {
    if name != "connect_saved" {
        return Ok(());
    }
    let id = args
        .get("conn_id")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())
        .ok_or("Missing conn_id")?;
    let saved = crate::commands::connection::load_saved_connections()
        .await
        .map_err(|error| error.0)?;
    let id = saved_connection(&saved, id)?.id.clone();
    args.as_object_mut()
        .ok_or("MCP arguments must be an object")?
        .insert("conn_id".into(), Value::String(id));
    Ok(())
}

pub(crate) async fn prepare(
    name: &str,
    args: &Value,
    state: &AppState,
) -> Result<RequestContext, String> {
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|error| error.0)?;
    let requirements = access::requirements(name, args, state)?;
    let saved = if requirements
        .iter()
        .any(|requirement| requirement.connection_id.is_some())
    {
        crate::commands::connection::load_saved_connections()
            .await
            .map_err(|error| error.0)?
    } else {
        Vec::new()
    };
    let mut targets: Vec<BoundTarget> = Vec::new();
    for id in requirements
        .iter()
        .filter_map(|requirement| requirement.connection_id.as_deref())
    {
        if targets.iter().any(|target| target.access.id == id) {
            continue;
        }
        let stored = saved.iter().find(|connection| connection.id == id);
        let active = state.connection_target(id).ok();
        if stored.is_none() && active.is_none() {
            return Err(format!("Connection '{id}' not found"));
        }
        let name = stored
            .map(|connection| connection.name.clone())
            .or_else(|| active.as_ref().map(|(meta, _)| meta.name.clone()))
            .ok_or("Connection has no name")?;
        let engine = active
            .as_ref()
            .map(|(meta, _)| meta.db_type.clone())
            .or_else(|| stored.map(|connection| connection.db_type.clone()))
            .ok_or("Connection has no engine")?;
        let driver = active.map(|(_, driver)| driver);
        let read_only = if driver.is_some() {
            state.is_read_only(id)
        } else {
            stored
                .and_then(|connection| connection.advanced.as_ref())
                .is_some_and(|advanced| advanced.read_only)
        };
        let namespace = driver
            .as_ref()
            .and_then(|driver| driver.current_namespace());
        targets.push(BoundTarget {
            access: AccessTarget {
                id: id.into(),
                name,
                engine,
                group: stored.and_then(|connection| connection.group.clone()),
                read_only,
            },
            driver,
            namespace,
            saved_config: crate::commands::connection::saved_connection_identity(id)
                .map_err(|error| error.0)?,
        });
    }
    let access_targets = targets
        .iter()
        .map(|target| target.access.clone())
        .collect::<Vec<_>>();
    // The driver used to classify a query must still be the driver bound to the
    // authorization; a reconnect during preparation invalidates the snapshot.
    if access::requirements(name, args, state)? != requirements {
        return Err("MCP request classification changed; retry the request".into());
    }
    for target in &targets {
        match (&target.driver, state.driver(&target.access.id)) {
            (Some(expected), Ok(current)) if Arc::ptr_eq(expected, &current) => {}
            (None, Err(_)) => {}
            _ => return Err("Connection changed during MCP authorization".into()),
        }
    }
    let mode = access::authorize(&settings, &requirements, &access_targets)?;
    let needs_write_driver = requirements.iter().any(|requirement| {
        matches!(
            requirement.capability,
            Capability::InsertData
                | Capability::UpdateData
                | Capability::DeleteData
                | Capability::BatchEdit
                | Capability::RawWrite
                | Capability::CreateCheckpoint
        )
    });
    let permissions = settings
        .mcp_access
        .clone()
        .ok_or("Missing MCP access settings")?;
    Ok(RequestContext {
        mode,
        permissions,
        read_only: settings.mcp_read_only,
        filter_mode: settings.mcp_filter_mode,
        allowed_connections: settings.mcp_allowed_connections,
        allowed_groups: settings.mcp_allowed_groups,
        blacklist: settings.ai.context_blacklist_tables,
        needs_write_driver,
        targets,
    })
}

impl RequestContext {
    pub(crate) fn matches(&self, current: &Self) -> bool {
        self.mode == current.mode
            && self.permissions == current.permissions
            && self.read_only == current.read_only
            && self.filter_mode == current.filter_mode
            && self.allowed_connections == current.allowed_connections
            && self.allowed_groups == current.allowed_groups
            && self.blacklist == current.blacklist
            && self.needs_write_driver == current.needs_write_driver
            && self.targets.len() == current.targets.len()
            && self
                .targets
                .iter()
                .zip(&current.targets)
                .all(|(left, right)| {
                    left.access == right.access
                        && left.namespace == right.namespace
                        && left.saved_config == right.saved_config
                        && match (&left.driver, &right.driver) {
                            (None, None) => true,
                            (Some(left), Some(right)) => Arc::ptr_eq(left, right),
                            _ => false,
                        }
                })
    }

    pub(crate) fn driver(&self, id: &str) -> Option<Arc<dyn Driver>> {
        self.targets
            .iter()
            .find(|target| target.access.id == id)
            .and_then(|target| target.driver.clone())
    }

    pub(crate) fn needs_write_driver(&self) -> bool {
        self.needs_write_driver
    }

    pub(crate) fn engine(&self, id: &str) -> Option<&str> {
        self.targets
            .iter()
            .find(|target| target.access.id == id)
            .map(|target| target.access.engine.as_str())
    }

    pub(crate) fn namespace(&self, id: &str) -> Option<&str> {
        self.targets
            .iter()
            .find(|target| target.access.id == id)
            .and_then(|target| target.namespace.as_deref())
    }

    pub(crate) fn saved_config(&self, id: &str) -> Option<Value> {
        self.targets
            .iter()
            .find(|target| target.access.id == id)
            .and_then(|target| target.saved_config.clone())
    }

    pub(crate) fn target_names(&self) -> String {
        self.targets
            .iter()
            .map(|target| target.access.name.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    }

    pub(crate) fn target_engines(&self) -> String {
        let mut engines = self
            .targets
            .iter()
            .map(|target| target.access.engine.as_str())
            .collect::<Vec<_>>();
        engines.sort_unstable();
        engines.dedup();
        engines.join(", ")
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn connection_names_must_resolve_unambiguously() {
        let saved = vec![
            ConnectionConfig {
                id: "a".into(),
                name: "DB".into(),
                ..Default::default()
            },
            ConnectionConfig {
                id: "b".into(),
                name: "db".into(),
                ..Default::default()
            },
        ];
        assert_eq!(saved_connection(&saved, "a").unwrap().id, "a");
        assert!(saved_connection(&saved, "db").is_err());
        assert!(saved_connection(&saved, "missing").is_err());
    }
}
