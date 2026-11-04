use super::*;

pub(super) async fn tool_list_connections(state: &AppState) -> Result<String, String> {
    use super::super::access::{authorize, AccessMode, AccessTarget, Capability, Requirement};
    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;
    let saved = crate::commands::connection::load_saved_connections()
        .await
        .map_err(|e| e.0)?;
    let access = settings
        .mcp_access
        .as_ref()
        .ok_or("Missing MCP access settings")?;
    let global_mode = access.resolve(Capability::ListConnections, None, None).0;
    let metas: Vec<ConnectionMeta> = {
        let conns = state.connections.lock().map_err(|e| e.to_string())?;
        conns.values().map(|e| e.meta.clone()).collect()
    };
    let mut allowed = Vec::new();
    for meta in metas {
        let group = saved
            .iter()
            .find(|connection| connection.id == meta.id)
            .and_then(|connection| connection.group.clone());
        let target = AccessTarget {
            id: meta.id.clone(),
            name: meta.name.clone(),
            engine: meta.db_type.clone(),
            group,
            read_only: state.is_read_only(&meta.id),
        };
        let required = [Requirement {
            capability: Capability::ListConnections,
            connection_id: Some(meta.id.clone()),
        }];
        let allowed_mode = authorize(&settings, &required, &[target]);
        if matches!(allowed_mode, Ok(AccessMode::Auto))
            || (global_mode == AccessMode::Manual && matches!(allowed_mode, Ok(AccessMode::Manual)))
        {
            allowed.push(meta);
        }
    }
    serde_json::to_string_pretty(&allowed).map_err(|error| error.to_string())
}

pub(super) async fn tool_connect_saved(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    check_connection_management_permission().await?;
    let context = authorization.ok_or("MCP connection was not authorized")?;
    let identity = context
        .saved_config(conn_id)
        .ok_or("Saved connection not found")?;
    let current_identity =
        crate::commands::connection::saved_connection_identity(conn_id).map_err(|e| e.0)?;
    if current_identity.as_ref() != Some(&identity) {
        return Err("Saved connection changed while awaiting MCP authorization".into());
    }
    ensure_connection_mcp_allowed(conn_id).await?;

    // Check if already active
    {
        let conns = state.connections.lock().map_err(|e| e.to_string())?;
        if let Some(active) = conns.get(conn_id) {
            if !context
                .driver(conn_id)
                .is_some_and(|driver| std::sync::Arc::ptr_eq(&driver, &active.driver))
            {
                return Err("Connection changed while awaiting MCP authorization".into());
            }
            return Ok(serde_json::to_string_pretty(&json!({
                "id": active.meta.id,
                "name": active.meta.name,
                "db_type": active.meta.db_type,
                "status": "already_connected"
            }))
            .unwrap_or_default());
        }
    }

    if context.driver(conn_id).is_some() {
        return Err("Connection changed while awaiting MCP authorization".into());
    }
    let target =
        crate::commands::connection::resolve_mcp_connection_snapshot(identity).map_err(|e| e.0)?;
    let meta = crate::commands::connection::connect_mcp_if_absent(target, state)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&json!({
        "id": meta.id,
        "name": meta.name,
        "db_type": meta.db_type,
        "status": "connected"
    }))
    .unwrap_or_default())
}

pub(super) async fn tool_create_connection(
    args: Value,
    state: &AppState,
) -> Result<String, String> {
    let config_val = args.get("config").ok_or("Missing config object")?;
    check_connection_management_permission().await?;
    let mut config: ConnectionConfig = serde_json::from_value(config_val.clone())
        .map_err(|e| format!("Invalid connection config: {e}"))?;

    let settings = crate::commands::settings::load_settings_internal()
        .await
        .map_err(|e| e.0)?;

    if config.id.is_empty() {
        config.id = uuid::Uuid::new_v4().to_string();
    }
    if crate::commands::connection::saved_connection_identity(&config.id)
        .map_err(|e| e.0)?
        .is_some()
    {
        return Err("MCP cannot create a connection with a saved connection ID".into());
    }

    if settings.mcp_filter_mode == "whitelist" {
        return Err("Creating connections is unavailable with the MCP allowlist; connect a saved connection instead.".into());
    }

    let meta = crate::commands::connection::connect_mcp_new(config, state)
        .await
        .map_err(|e| e.0)?;
    Ok(serde_json::to_string_pretty(&json!({
        "id": meta.id,
        "name": meta.name,
        "db_type": meta.db_type,
        "status": "connected"
    }))
    .unwrap_or_default())
}

pub(super) async fn tool_disconnect_connection(
    args: Value,
    state: &AppState,
    authorization: Option<&super::super::access_runtime::RequestContext>,
) -> Result<String, String> {
    let conn_id = args["conn_id"].as_str().ok_or("Missing conn_id")?;
    check_connection_management_permission().await?;
    ensure_connection_mcp_allowed(conn_id).await?;
    let expected = authorization
        .and_then(|context| context.driver(conn_id))
        .ok_or("MCP connection was not authorized")?;
    state
        .disconnect_if_driver(conn_id, &expected)
        .map_err(|e| e.0)?;
    Ok(json!({ "id": conn_id, "status": "disconnected" }).to_string())
}
