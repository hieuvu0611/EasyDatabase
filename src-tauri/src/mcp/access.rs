//! Resolution of MCP capabilities at global, connection-group and connection scope.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Capability {
    ListConnections,
    Connect,
    CreateConnection,
    Disconnect,
    ReadSchema,
    ReadData,
    InsertData,
    UpdateData,
    DeleteData,
    BatchEdit,
    RawWrite,
    SwitchDatabase,
    CreateCheckpoint,
    ListCheckpoints,
    ListSavedQueries,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AccessMode {
    Disabled,
    Manual,
    Auto,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AccessSettings {
    #[serde(deserialize_with = "deserialize_version")]
    pub version: u32,
    pub global: BTreeMap<Capability, AccessMode>,
    pub groups: BTreeMap<String, BTreeMap<Capability, AccessMode>>,
    pub connections: BTreeMap<String, BTreeMap<Capability, AccessMode>>,
}

fn deserialize_version<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let version = u32::deserialize(deserializer)?;
    if version != 1 {
        return Err(serde::de::Error::custom(
            "unsupported MCP access settings version",
        ));
    }
    Ok(version)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum AccessSource {
    Connection,
    Group,
    Global,
    Default,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ToolAccess {
    Capability(Capability),
    Query,
    RedisCommand,
    MongoAggregate,
    Explain,
    Batch,
    CompareSchemas,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Requirement {
    pub capability: Capability,
    pub connection_id: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct AccessTarget {
    pub id: String,
    pub name: String,
    pub engine: String,
    pub group: Option<String>,
    pub read_only: bool,
}

impl Capability {
    fn requires_writable_access(self) -> bool {
        matches!(
            self,
            Self::Connect
                | Self::CreateConnection
                | Self::Disconnect
                | Self::InsertData
                | Self::UpdateData
                | Self::DeleteData
                | Self::BatchEdit
                | Self::RawWrite
                | Self::CreateCheckpoint
        )
    }
}

/// Evaluate every requirement against one settings snapshot. The legacy allowlist
/// and read-only flags remain boundaries, irrespective of the configured mode.
pub(crate) fn authorize(
    settings: &crate::commands::settings::Settings,
    required: &[Requirement],
    targets: &[AccessTarget],
) -> Result<AccessMode, String> {
    if !matches!(settings.mcp_filter_mode.as_str(), "all" | "whitelist") {
        return Err("Invalid MCP connection filter mode".into());
    }
    let access = settings
        .mcp_access
        .as_ref()
        .ok_or("Missing MCP access settings")?;
    access.validate()?;
    let mut modes = Vec::with_capacity(required.len());
    for requirement in required {
        let target = match requirement.connection_id.as_deref() {
            Some(id) => Some(
                targets
                    .iter()
                    .find(|target| target.id == id)
                    .ok_or("MCP target connection not found")?,
            ),
            None => None,
        };
        if let Some(target) = target {
            if settings.mcp_filter_mode == "whitelist"
                && !settings.mcp_allowed_connections.iter().any(|id| {
                    id.eq_ignore_ascii_case(&target.id) || id.eq_ignore_ascii_case(&target.name)
                })
                && !target.group.as_ref().is_some_and(|group| {
                    settings
                        .mcp_allowed_groups
                        .iter()
                        .any(|allowed| allowed.eq_ignore_ascii_case(group))
                })
            {
                return Err("Connection is not allowed by the MCP connection filter".into());
            }
        }
        if requirement.capability.requires_writable_access()
            && (settings.mcp_read_only || target.is_some_and(|target| target.read_only))
        {
            return Err("MCP operation is blocked by read-only mode".into());
        }
        let mode = access
            .resolve(
                requirement.capability,
                target.map(|t| t.id.as_str()),
                target.and_then(|t| t.group.as_deref()),
            )
            .0;
        modes.push(mode);
    }
    Ok(combined_mode(modes))
}

/// A multi-resource request must satisfy every requirement. Manual review is
/// required if any otherwise permitted requirement is configured as Manual.
pub(crate) fn combined_mode(modes: impl IntoIterator<Item = AccessMode>) -> AccessMode {
    let mut combined = AccessMode::Auto;
    let mut any = false;
    for mode in modes {
        any = true;
        match mode {
            AccessMode::Disabled => return AccessMode::Disabled,
            AccessMode::Manual => combined = AccessMode::Manual,
            AccessMode::Auto => {}
        }
    }
    if any {
        combined
    } else {
        AccessMode::Disabled
    }
}

/// Classify all resources affected by a request before any handler can run.
pub(crate) fn requirements(
    name: &str,
    args: &serde_json::Value,
    state: &crate::state::AppState,
) -> Result<Vec<Requirement>, String> {
    use self::Capability::*;
    let kind = classify_tool(name).ok_or_else(|| format!("Unknown MCP tool: {name}"))?;
    let field = |key: &str| -> Result<&str, String> {
        args.get(key)
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| format!("Missing or invalid {key}"))
    };
    let mut result = Vec::new();
    let mut add = |capability, connection_id: Option<&str>| {
        result.push(Requirement {
            capability,
            connection_id: connection_id.map(str::to_owned),
        });
    };
    match kind {
        ToolAccess::CompareSchemas => {
            add(ReadSchema, Some(field("source_conn_id")?));
            add(ReadSchema, Some(field("target_conn_id")?));
        }
        ToolAccess::Capability(capability) => {
            let global = matches!(
                capability,
                ListConnections | CreateConnection | ListSavedQueries
            );
            add(
                capability,
                if global {
                    None
                } else {
                    Some(field("conn_id")?)
                },
            );
            if matches!(name, "mongo_update_documents" | "mongo_replace_document") {
                match args.get("upsert") {
                    Some(serde_json::Value::Bool(true)) => add(InsertData, Some(field("conn_id")?)),
                    Some(serde_json::Value::Bool(false)) | None => {}
                    Some(_) => return Err("Invalid upsert flag".into()),
                }
            }
        }
        ToolAccess::Batch => {
            let id = field("conn_id")?;
            add(BatchEdit, Some(id));
            for (key, capability) in [
                ("inserts", InsertData),
                ("updates", UpdateData),
                ("deletes", DeleteData),
            ] {
                if let Some(value) = args.get(key) {
                    let entries = value
                        .as_array()
                        .ok_or_else(|| format!("Invalid {key} array"))?;
                    if !entries.is_empty() {
                        add(capability, Some(id));
                    }
                }
            }
        }
        ToolAccess::Query | ToolAccess::Explain => {
            let id = field("conn_id")?;
            let sql = field("sql")?;
            let driver = state.driver(id).map_err(|e| e.0)?;
            if kind == ToolAccess::Explain {
                let analyze = match args.get("analyze") {
                    None => false,
                    Some(value) => value.as_bool().ok_or("Invalid analyze flag")?,
                };
                let plan =
                    crate::agent_actions::explain::plan_explain(driver.as_ref(), sql, analyze)
                        .map_err(|e| e.0)?;
                add(ReadData, Some(id));
                if plan.requires_write_permission() {
                    add(RawWrite, Some(id));
                }
            } else {
                add(ReadData, Some(id));
                if !driver.is_read_only_query(sql) {
                    add(RawWrite, Some(id));
                }
            }
        }
        ToolAccess::RedisCommand => {
            let id = field("conn_id")?;
            let command = field("command")?;
            add(ReadData, Some(id));
            if !crate::drivers::is_read_only_redis_command(command) {
                add(RawWrite, Some(id));
            }
        }
        ToolAccess::MongoAggregate => {
            let id = field("conn_id")?;
            let pipeline: serde_json::Value = serde_json::from_str(field("pipeline_json")?)
                .map_err(|e| format!("Invalid aggregation pipeline: {e}"))?;
            let stages = pipeline
                .as_array()
                .ok_or("Aggregation pipeline must be an array")?;
            let mut writes = false;
            for stage in stages {
                let object = stage.as_object().ok_or("Invalid aggregation stage")?;
                if object.len() != 1 {
                    return Err("Invalid aggregation stage".into());
                }
                writes |= object.contains_key("$out") || object.contains_key("$merge");
            }
            add(ReadData, Some(id));
            if writes {
                add(RawWrite, Some(id));
            }
        }
    }
    Ok(result)
}

pub(crate) fn classify_tool(name: &str) -> Option<ToolAccess> {
    use self::Capability::*;
    use ToolAccess::*;
    Some(match name {
        "list_connections" => Capability(ListConnections),
        "connect_saved" => Capability(Connect),
        "create_connection" => Capability(CreateConnection),
        "disconnect_connection" => Capability(Disconnect),
        "list_databases" | "list_schemas" | "list_tables" | "describe_table"
        | "describe_schema" | "list_indexes" | "list_foreign_keys" => Capability(ReadSchema),
        "count_rows" | "mongo_query" | "mongo_count" => Capability(ReadData),
        "insert_row" | "mongo_insert_document" => Capability(InsertData),
        "update_row" | "mongo_update_documents" | "mongo_replace_document" => {
            Capability(UpdateData)
        }
        "delete_row" | "mongo_delete_documents" => Capability(DeleteData),
        "apply_batch_edits" => Batch,
        "run_query" => Query,
        "redis_command" => RedisCommand,
        "mongo_aggregate" => MongoAggregate,
        "explain_query" => Explain,
        "compare_schemas" => CompareSchemas,
        "set_database" => Capability(SwitchDatabase),
        "create_checkpoint" => Capability(CreateCheckpoint),
        "list_checkpoints" => Capability(ListCheckpoints),
        "list_saved_queries" => Capability(ListSavedQueries),
        _ => return None,
    })
}

impl AccessSettings {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err("Unsupported MCP access settings version".into());
        }
        let mut names = std::collections::BTreeSet::new();
        for name in self.groups.keys() {
            if name.trim().is_empty() || name != name.trim() || !names.insert(name.to_lowercase()) {
                return Err("MCP access group names must be unique and nonempty".into());
            }
        }
        if self
            .connections
            .keys()
            .any(|id| id.trim().is_empty() || id != id.trim())
        {
            return Err("MCP access connection IDs must be nonempty".into());
        }
        if self
            .groups
            .values()
            .chain(self.connections.values())
            .any(|permissions| {
                [
                    Capability::ListConnections,
                    Capability::CreateConnection,
                    Capability::ListSavedQueries,
                ]
                .iter()
                .any(|capability| permissions.contains_key(capability))
            })
        {
            return Err(
                "Global MCP capabilities cannot be overridden for a group or connection".into(),
            );
        }
        Ok(())
    }

    pub(crate) fn new_install() -> Self {
        use AccessMode::Auto;
        use Capability::{
            ListCheckpoints, ListConnections, ListSavedQueries, ReadData, ReadSchema,
        };
        Self {
            version: 1,
            global: BTreeMap::from([
                (ListConnections, Auto),
                (ReadSchema, Auto),
                (ReadData, Auto),
                (ListCheckpoints, Auto),
                (ListSavedQueries, Auto),
            ]),
            groups: BTreeMap::new(),
            connections: BTreeMap::new(),
        }
    }

    /// Derive the former global behavior without changing the existing hard gates.
    pub(crate) fn from_legacy(settings: &crate::commands::settings::Settings) -> Self {
        use AccessMode::{Auto, Disabled, Manual};
        use Capability::*;
        let read = |enabled| if enabled { Auto } else { Disabled };
        let write = if settings.mcp_allow_mutation {
            Manual
        } else {
            Disabled
        };
        let global = BTreeMap::from([
            (ListConnections, Auto),
            (Connect, read(settings.mcp_allow_connection_management)),
            (
                CreateConnection,
                read(settings.mcp_allow_connection_management),
            ),
            (Disconnect, read(settings.mcp_allow_connection_management)),
            (ReadSchema, read(settings.mcp_allow_schema)),
            (ReadData, read(settings.mcp_allow_query)),
            (InsertData, write),
            (UpdateData, write),
            (DeleteData, write),
            (BatchEdit, write),
            (
                RawWrite,
                if settings.mcp_allow_mutation && settings.mcp_allow_raw_execute {
                    Manual
                } else {
                    Disabled
                },
            ),
            (SwitchDatabase, read(settings.mcp_allow_query)),
            (CreateCheckpoint, write),
            (ListCheckpoints, read(settings.mcp_allow_schema)),
            (ListSavedQueries, Auto),
        ]);
        Self {
            version: 1,
            global,
            groups: BTreeMap::new(),
            connections: BTreeMap::new(),
        }
    }

    pub(crate) fn resolve(
        &self,
        capability: Capability,
        connection_id: Option<&str>,
        group: Option<&str>,
    ) -> (AccessMode, AccessSource) {
        if let Some(mode) = connection_id
            .and_then(|id| self.connections.get(id))
            .and_then(|permissions| permissions.get(&capability))
        {
            return (*mode, AccessSource::Connection);
        }
        if let Some(mode) = group
            .and_then(|name| {
                self.groups
                    .iter()
                    .find(|(key, _)| key.to_lowercase() == name.to_lowercase())
                    .map(|(_, permissions)| permissions)
            })
            .and_then(|permissions| permissions.get(&capability))
        {
            return (*mode, AccessSource::Group);
        }
        match self.global.get(&capability) {
            Some(mode) => (*mode, AccessSource::Global),
            None => (AccessMode::Disabled, AccessSource::Default),
        }
    }
}

#[cfg(test)]
#[allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::field_reassign_with_default
)]
mod tests {
    use super::*;

    #[test]
    fn most_specific_permission_wins_and_missing_permissions_are_disabled() {
        let capability = Capability::InsertData;
        let mut settings = AccessSettings {
            version: 1,
            global: BTreeMap::from([(capability, AccessMode::Manual)]),
            groups: BTreeMap::from([(
                "dev".into(),
                BTreeMap::from([(capability, AccessMode::Auto)]),
            )]),
            connections: BTreeMap::from([(
                "connection-1".into(),
                BTreeMap::from([(capability, AccessMode::Disabled)]),
            )]),
        };
        assert_eq!(
            settings.resolve(capability, Some("connection-1"), Some("dev")),
            (AccessMode::Disabled, AccessSource::Connection)
        );
        assert_eq!(
            settings.resolve(capability, Some("other"), Some("dev")),
            (AccessMode::Auto, AccessSource::Group)
        );
        assert_eq!(
            settings.resolve(capability, Some("other"), Some("DEV")),
            (AccessMode::Auto, AccessSource::Group)
        );
        assert_eq!(
            settings.resolve(capability, None, None),
            (AccessMode::Manual, AccessSource::Global)
        );
        settings.global.clear();
        assert_eq!(
            settings.resolve(capability, None, None),
            (AccessMode::Disabled, AccessSource::Default)
        );
    }

    #[test]
    fn unknown_permission_modes_are_rejected() {
        let input =
            r#"{"version":1,"global":{"insert_data":"allow"},"groups":{},"connections":{}}"#;
        assert!(serde_json::from_str::<AccessSettings>(input).is_err());
    }

    #[test]
    fn unknown_access_settings_versions_are_rejected() {
        let input = r#"{"version":2,"global":{},"groups":{},"connections":{}}"#;
        assert!(serde_json::from_str::<AccessSettings>(input).is_err());
    }

    #[test]
    fn ambiguous_group_names_and_invalid_connection_ids_are_rejected() {
        let mut settings = AccessSettings::new_install();
        settings
            .groups
            .insert("Development".into(), BTreeMap::new());
        settings
            .groups
            .insert("development".into(), BTreeMap::new());
        assert!(settings.validate().is_err());
        settings.groups.remove("development");
        settings.connections.insert(" ".into(), BTreeMap::new());
        assert!(settings.validate().is_err());
        settings.connections.clear();
        settings
            .groups
            .get_mut("Development")
            .unwrap()
            .insert(Capability::CreateConnection, AccessMode::Auto);
        assert!(settings.validate().is_err());
    }

    #[test]
    fn multiple_required_permissions_use_the_most_restrictive_mode() {
        use AccessMode::*;
        assert_eq!(combined_mode([Auto, Auto]), Auto);
        assert_eq!(combined_mode([Auto, Manual]), Manual);
        assert_eq!(combined_mode([Manual, Disabled, Auto]), Disabled);
        assert_eq!(combined_mode([]), Disabled);
    }

    #[test]
    fn authorization_enforces_whitelist_read_only_and_all_targets() {
        let mut settings = crate::commands::settings::Settings::default();
        settings.mcp_read_only = false;
        settings.mcp_filter_mode = "whitelist".into();
        settings.mcp_allowed_groups = vec!["Development".into()];
        let access = settings.mcp_access.as_mut().unwrap();
        access
            .global
            .insert(Capability::InsertData, AccessMode::Auto);
        access
            .global
            .insert(Capability::ReadSchema, AccessMode::Auto);
        let target = AccessTarget {
            id: "db1".into(),
            name: "development-db".into(),
            engine: "postgres".into(),
            group: Some("development".into()),
            read_only: false,
        };
        let insert = vec![Requirement {
            capability: Capability::InsertData,
            connection_id: Some("db1".into()),
        }];
        assert_eq!(
            authorize(&settings, &insert, std::slice::from_ref(&target)).unwrap(),
            AccessMode::Auto
        );
        settings.mcp_read_only = true;
        assert!(authorize(&settings, &insert, std::slice::from_ref(&target)).is_err());
        settings.mcp_read_only = false;
        let mut read_only = target.clone();
        read_only.read_only = true;
        assert!(authorize(&settings, &insert, &[read_only]).is_err());
        let second = AccessTarget {
            id: "db2".into(),
            name: "other-db".into(),
            engine: "postgres".into(),
            group: None,
            read_only: false,
        };
        let compare = vec![
            Requirement {
                capability: Capability::ReadSchema,
                connection_id: Some("db1".into()),
            },
            Requirement {
                capability: Capability::ReadSchema,
                connection_id: Some("db2".into()),
            },
        ];
        assert!(authorize(&settings, &compare, &[target, second]).is_err());
    }

    #[test]
    fn legacy_capabilities_preserve_manual_writes_and_auto_connection_management() {
        let mut old = crate::commands::settings::Settings::default();
        old.mcp_read_only = false;
        old.mcp_allow_mutation = true;
        old.mcp_allow_raw_execute = true;
        let access = AccessSettings::from_legacy(&old);
        assert_eq!(
            access.resolve(Capability::InsertData, None, None).0,
            AccessMode::Manual
        );
        assert_eq!(
            access.resolve(Capability::RawWrite, None, None).0,
            AccessMode::Manual
        );
        assert_eq!(
            access.resolve(Capability::Connect, None, None).0,
            AccessMode::Auto
        );
        old.mcp_allow_mutation = false;
        old.mcp_allow_connection_management = false;
        let disabled = AccessSettings::from_legacy(&old);
        assert_eq!(
            disabled.resolve(Capability::InsertData, None, None).0,
            AccessMode::Disabled
        );
        assert_eq!(
            disabled.resolve(Capability::RawWrite, None, None).0,
            AccessMode::Disabled
        );
        assert_eq!(
            disabled.resolve(Capability::Connect, None, None).0,
            AccessMode::Disabled
        );
    }

    #[test]
    fn new_install_does_not_enable_writes_or_connection_management() {
        let access = AccessSettings::new_install();
        for capability in [
            Capability::InsertData,
            Capability::RawWrite,
            Capability::Connect,
        ] {
            assert_eq!(
                access.resolve(capability, None, None).0,
                AccessMode::Disabled
            );
        }
        assert_eq!(
            access.resolve(Capability::ReadData, None, None).0,
            AccessMode::Auto
        );
    }

    #[test]
    fn every_advertised_tool_has_an_access_classification() {
        let definitions = super::super::tools::tool_definitions();
        for tool in definitions.as_array().expect("tool list") {
            let name = tool["name"].as_str().expect("tool name");
            assert!(classify_tool(name).is_some(), "unclassified tool: {name}");
        }
        assert_eq!(classify_tool("unknown_tool"), None);
    }

    #[test]
    fn multi_target_and_batch_requests_require_each_capability() {
        use Capability::*;
        let state = crate::state::AppState::new();
        let compare = requirements(
            "compare_schemas",
            &serde_json::json!({"source_conn_id":"a","target_conn_id":"b"}),
            &state,
        )
        .unwrap();
        assert_eq!(
            compare,
            vec![
                Requirement {
                    capability: ReadSchema,
                    connection_id: Some("a".into())
                },
                Requirement {
                    capability: ReadSchema,
                    connection_id: Some("b".into())
                },
            ]
        );
        let batch = requirements(
            "apply_batch_edits",
            &serde_json::json!({"conn_id":"a","inserts":[{}],"updates":[],"deletes":[{}]}),
            &state,
        )
        .unwrap();
        assert_eq!(
            batch.iter().map(|r| r.capability).collect::<Vec<_>>(),
            vec![BatchEdit, InsertData, DeleteData]
        );
        assert!(requirements(
            "apply_batch_edits",
            &serde_json::json!({"conn_id":"a","deletes":{}}),
            &state
        )
        .is_err());
        assert!(requirements(
            "compare_schemas",
            &serde_json::json!({"source_conn_id":"a"}),
            &state
        )
        .is_err());
    }

    #[test]
    fn mongo_upserts_require_insert_permission() {
        let state = crate::state::AppState::new();
        for tool in ["mongo_update_documents", "mongo_replace_document"] {
            for (value, expected) in [(true, 2), (false, 1)] {
                let required = requirements(
                    tool,
                    &serde_json::json!({"conn_id":"c", "upsert":value}),
                    &state,
                )
                .unwrap();
                assert_eq!(required.len(), expected);
                assert_eq!(required[0].capability, Capability::UpdateData);
                if value {
                    assert_eq!(required[1].capability, Capability::InsertData);
                }
            }
            assert!(requirements(
                tool,
                &serde_json::json!({"conn_id":"c", "upsert":"true"}),
                &state
            )
            .is_err());
        }
    }

    #[test]
    fn mongo_pipeline_writes_and_malformed_inputs_fail_closed() {
        let state = crate::state::AppState::new();
        let args = serde_json::json!({"conn_id":"c","pipeline_json":"[{\"$match\":{}},{\"$out\":\"target\"}]"});
        let required = requirements("mongo_aggregate", &args, &state).unwrap();
        assert_eq!(
            required.iter().map(|r| r.capability).collect::<Vec<_>>(),
            vec![Capability::ReadData, Capability::RawWrite]
        );
        assert!(requirements(
            "mongo_aggregate",
            &serde_json::json!({"conn_id":"c","pipeline_json":"not-json"}),
            &state
        )
        .is_err());
        assert!(requirements("unknown", &serde_json::json!({}), &state).is_err());
    }

    #[test]
    fn redis_write_commands_require_read_and_raw_write_permissions() {
        let state = crate::state::AppState::new();
        let required = requirements(
            "redis_command",
            &serde_json::json!({"conn_id":"c", "command":"GETSET key value"}),
            &state,
        )
        .unwrap();
        assert_eq!(
            required
                .iter()
                .map(|item| item.capability)
                .collect::<Vec<_>>(),
            vec![Capability::ReadData, Capability::RawWrite]
        );
    }

    #[test]
    fn group_resolution_uses_the_same_unicode_case_normalization_as_validation() {
        let mut settings = AccessSettings::new_install();
        settings.groups.insert(
            "Đội".into(),
            BTreeMap::from([(Capability::InsertData, AccessMode::Manual)]),
        );
        assert!(settings.validate().is_ok());
        assert_eq!(
            settings
                .resolve(Capability::InsertData, None, Some("đỘI"))
                .0,
            AccessMode::Manual
        );
    }
}
