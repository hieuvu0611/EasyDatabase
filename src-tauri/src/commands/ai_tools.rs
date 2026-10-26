//! Agent tool registry: one source for the JSON Schemas sent to providers and
//! for validating the calls that come back, plus the provider-specific message
//! shapes that carry tool calls and results by call ID.

use super::ai::{AgentChatMessage, AgentToolCallDto, ResolvedAiTarget};
use serde_json::{json, Map, Value};

#[derive(Clone, Copy)]
enum ParamKind {
    Str,
    Bool,
    Array,
    Enum(&'static [&'static str]),
}

struct Param {
    name: &'static str,
    kind: ParamKind,
    required: bool,
    description: &'static str,
}

struct ToolSpec {
    name: &'static str,
    description: &'static str,
    params: &'static [Param],
}

const fn req(name: &'static str, kind: ParamKind, description: &'static str) -> Param {
    Param {
        name,
        kind,
        required: true,
        description,
    }
}

const fn opt(name: &'static str, kind: ParamKind, description: &'static str) -> Param {
    Param {
        name,
        kind,
        required: false,
        description,
    }
}

const TABLE_VIEWS: &[&str] = &["table", "tree", "text", "structure", "indexes", "ddl"];

const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: "list_tables",
        description: "List all tables/collections in the active database.",
        params: &[],
    },
    ToolSpec {
        name: "describe_table",
        description: "Inspect columns, types, keys and indexes of a table.",
        params: &[req("table", ParamKind::Str, "Table or collection name.")],
    },
    ToolSpec {
        name: "run_read_query",
        description: "Run a read-only query on the active connection. The backend rejects anything that is not a read.",
        params: &[
            req("sql", ParamKind::Str, "SELECT / read query."),
            opt("explanation", ParamKind::Str, "Brief reason."),
        ],
    },
    ToolSpec {
        name: "explain_query",
        description: "Get the execution plan of one read statement. With analyze=true the statement is actually run (read-only) for real timings.",
        params: &[
            req("sql", ParamKind::Str, "A single read statement."),
            opt("analyze", ParamKind::Bool, "Run it for real timings."),
        ],
    },
    ToolSpec {
        name: "execute_write_query",
        description: "Execute an INSERT/UPDATE/DELETE/DDL statement. Requires user approval when the mode demands it.",
        params: &[
            req("sql", ParamKind::Str, "Write or DDL statement."),
            opt("explanation", ParamKind::Str, "Impact summary."),
        ],
    },
    ToolSpec {
        name: "propose_row_changes",
        description: "Preview updates to existing rows by primary key. Reads the current rows and returns a diff and a single-use token; nothing is written. Follow with apply_row_changes.",
        params: &[
            req("table", ParamKind::Str, "Table name."),
            req("pk_column", ParamKind::Str, "Primary key column."),
            req(
                "changes",
                ParamKind::Array,
                "Objects {\"pk_value\": <key>, \"values\": {\"column\": <new value>}}; at most 100.",
            ),
        ],
    },
    ToolSpec {
        name: "apply_row_changes",
        description: "Apply a previewed change set by its token. Requires user approval; fails without writing if a row changed since the preview.",
        params: &[req("token", ParamKind::Str, "Token returned by propose_row_changes.")],
    },
    ToolSpec {
        name: "open_table_tab",
        description: "Open a table tab in the user's workspace.",
        params: &[
            req("table", ParamKind::Str, "Table or collection name."),
            opt("view", ParamKind::Enum(TABLE_VIEWS), "Which view to show."),
            opt("filter", ParamKind::Str, "Optional WHERE condition."),
        ],
    },
    ToolSpec {
        name: "open_sql_console",
        description: "Open a SQL console tab with a query. Writes are loaded but never auto-run.",
        params: &[
            opt("sql", ParamKind::Str, "Query to load."),
            opt("title", ParamKind::Str, "Tab title."),
            opt("auto_run", ParamKind::Bool, "Run a read query immediately."),
        ],
    },
    ToolSpec {
        name: "open_er_diagram",
        description: "Open or update the interactive ER diagram. To review tables related to one table, pass table and focus_depth. Use this instead of opening separate data tabs. Omit table and only_related to show the full diagram.",
        params: &[
            opt("database", ParamKind::Str, "Optional database/schema."),
            opt("title", ParamKind::Str, "Tab title."),
            opt("table", ParamKind::Str, "Focus this table and its related tables."),
            opt("focus_depth", ParamKind::Enum(&["direct", "all"]), "Direct neighbours or the entire connected component. Requires table; defaults to direct."),
            opt("only_related", ParamKind::Bool, "Without table, hide all isolated tables."),
            opt("view_mode", ParamKind::Enum(&["all", "keys", "compact"]), "Column detail level."),
            opt("layout", ParamKind::Enum(&["hierarchical", "grid", "radial"]), "Diagram layout."),
        ],
    },
    ToolSpec {
        name: "open_compare_sync",
        description: "Open the Schema & Data Compare tab.",
        params: &[opt("title", ParamKind::Str, "Tab title.")],
    },
    ToolSpec {
        name: "save_sql_snippet",
        description: "Save a useful query to Saved Queries.",
        params: &[
            opt("name", ParamKind::Str, "Snippet name."),
            req("sql", ParamKind::Str, "SQL to save."),
        ],
    },
    ToolSpec {
        name: "save_memory",
        description: "Persist a learned rule or domain convention for this connection.",
        params: &[
            opt("name", ParamKind::Str, "Short title."),
            req("content", ParamKind::Str, "The fact to remember."),
        ],
    },
    ToolSpec {
        name: "use_skill",
        description: "Load a skill from the Available Skills Catalog.",
        params: &[req("name", ParamKind::Str, "Skill name.")],
    },
];

fn param_schema(p: &Param) -> Value {
    match p.kind {
        ParamKind::Str => json!({"type": "string", "description": p.description}),
        ParamKind::Bool => json!({"type": "boolean", "description": p.description}),
        ParamKind::Array => {
            json!({"type": "array", "items": {"type": "object"}, "description": p.description})
        }
        ParamKind::Enum(values) => {
            json!({"type": "string", "enum": values, "description": p.description})
        }
    }
}

fn input_schema(spec: &ToolSpec) -> Value {
    let properties: Map<String, Value> = spec
        .params
        .iter()
        .map(|p| (p.name.to_string(), param_schema(p)))
        .collect();
    let required: Vec<&str> = spec
        .params
        .iter()
        .filter(|p| p.required)
        .map(|p| p.name)
        .collect();
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

/// Tool definitions in OpenAI `tools` format.
#[must_use]
pub(super) fn openai_tools() -> Vec<Value> {
    TOOLS
        .iter()
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": input_schema(t),
                }
            })
        })
        .collect()
}

/// Tool definitions in Anthropic `tools` format.
#[must_use]
pub(super) fn claude_tools() -> Vec<Value> {
    TOOLS
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "input_schema": input_schema(t),
            })
        })
        .collect()
}

/// Checks a call against the registry: known tool, object arguments, no
/// unknown keys, required keys present, values of the declared type.
pub(super) fn validate_tool_call(name: &str, arguments: &Value) -> Result<(), String> {
    let spec = TOOLS
        .iter()
        .find(|t| t.name == name)
        .ok_or_else(|| format!("Unknown tool `{name}`."))?;
    let empty = Map::new();
    let args = match arguments {
        Value::Object(map) => map,
        Value::Null => &empty,
        _ => return Err(format!("Arguments of `{name}` must be a JSON object.")),
    };
    if let Some(key) = args
        .keys()
        .find(|k| !spec.params.iter().any(|p| p.name == k.as_str()))
    {
        return Err(format!("Unknown argument `{key}` for tool `{name}`."));
    }
    for p in spec.params {
        match (args.get(p.name), p.kind) {
            (None, _) if p.required => {
                return Err(format!(
                    "Missing required argument `{}` for tool `{name}`.",
                    p.name
                ))
            }
            (None, _) => {}
            (Some(Value::String(s)), ParamKind::Str) if !p.required || !s.trim().is_empty() => {}
            (Some(Value::Bool(_)), ParamKind::Bool) => {}
            (Some(Value::Array(items)), ParamKind::Array)
                if !items.is_empty() && items.iter().all(Value::is_object) => {}
            (Some(Value::String(s)), ParamKind::Enum(values)) if values.contains(&s.as_str()) => {}
            _ => {
                return Err(format!(
                    "Argument `{}` of tool `{name}` has the wrong type or value.",
                    p.name
                ))
            }
        }
    }
    Ok(())
}

/// Marks calls that fail validation so the frontend reports the error to the
/// model instead of executing them.
pub(super) fn mark_invalid_calls(calls: Vec<AgentToolCallDto>) -> Vec<AgentToolCallDto> {
    calls
        .into_iter()
        .map(|mut call| {
            call.error = validate_tool_call(&call.name, &call.arguments).err();
            call
        })
        .collect()
}

fn role_of(m: &AgentChatMessage) -> &'static str {
    if m.role == "assistant" {
        "assistant"
    } else {
        "user"
    }
}

/// Plain `(role, content)` pairs for providers/modes without native tool
/// calling: tool calls become a short note, results become one user message.
#[must_use]
pub(super) fn text_messages(messages: &[AgentChatMessage]) -> Vec<(&'static str, String)> {
    messages
        .iter()
        .map(|m| {
            if !m.tool_results.is_empty() {
                let body = m
                    .tool_results
                    .iter()
                    .map(|r| format!("Call {}: {}", r.id, r.content))
                    .collect::<Vec<_>>()
                    .join("\n\n");
                return (
                    "user",
                    format!("[Tool Execution Results]\n{body}\n\nContinue with the next step or give the final answer based on these results."),
                );
            }
            if m.content.trim().is_empty() && !m.tool_calls.is_empty() {
                let names: Vec<&str> = m.tool_calls.iter().map(|c| c.name.as_str()).collect();
                return (role_of(m), format!("Calling tools: {}", names.join(", ")));
            }
            (role_of(m), m.content.clone())
        })
        .collect()
}

/// OpenAI chat-completions messages with `tool_calls` / `role: "tool"` entries.
#[must_use]
pub(super) fn openai_native_messages(system: &str, messages: &[AgentChatMessage]) -> Vec<Value> {
    let mut out = vec![json!({"role": "system", "content": system})];
    for m in messages {
        if !m.tool_results.is_empty() {
            out.extend(
                m.tool_results
                    .iter()
                    .map(|r| json!({"role": "tool", "tool_call_id": r.id, "content": r.content})),
            );
        } else if !m.tool_calls.is_empty() {
            let calls: Vec<Value> = m
                .tool_calls
                .iter()
                .map(|c| {
                    json!({
                        "id": c.id,
                        "type": "function",
                        "function": {"name": c.name, "arguments": c.arguments.to_string()},
                    })
                })
                .collect();
            out.push(json!({
                "role": "assistant",
                "content": if m.content.is_empty() { Value::Null } else { json!(m.content) },
                "tool_calls": calls,
            }));
        } else {
            out.push(json!({"role": role_of(m), "content": m.content}));
        }
    }
    out
}

/// Anthropic messages with `tool_use` / `tool_result` content blocks.
#[must_use]
pub(super) fn claude_native_messages(messages: &[AgentChatMessage]) -> Vec<Value> {
    messages
        .iter()
        .map(|m| {
            if !m.tool_results.is_empty() {
                let blocks: Vec<Value> = m
                    .tool_results
                    .iter()
                    .map(|r| json!({"type": "tool_result", "tool_use_id": r.id, "content": r.content}))
                    .collect();
                json!({"role": "user", "content": blocks})
            } else if !m.tool_calls.is_empty() {
                let mut blocks = Vec::new();
                if !m.content.trim().is_empty() {
                    blocks.push(json!({"type": "text", "text": m.content}));
                }
                blocks.extend(m.tool_calls.iter().map(|c| {
                    json!({"type": "tool_use", "id": c.id, "name": c.name, "input": c.arguments})
                }));
                json!({"role": "assistant", "content": blocks})
            } else {
                json!({"role": role_of(m), "content": m.content})
            }
        })
        .collect()
}

/// True when `url` points at the vendor's own API host (or is empty = the default).
#[must_use]
fn is_official_endpoint(url: &str, host: &str) -> bool {
    let trimmed = url.trim();
    trimmed.is_empty() || trimmed.contains(host)
}

/// Whether to send tool definitions through the provider API. A profile can force it on;
/// otherwise only the official OpenAI and Anthropic endpoints qualify, because other
/// OpenAI-compatible servers may silently ignore `tools`.
#[must_use]
pub(super) fn supports_native_tools(target: &ResolvedAiTarget) -> bool {
    match target.provider.as_str() {
        "ollama" => false,
        _ if target.native_tools == Some(true) => true,
        "claude-api" => is_official_endpoint(&target.base_url, "api.anthropic.com"),
        "openai" => is_official_endpoint(&target.base_url, "api.openai.com"),
        _ => false,
    }
}

/// Drops leading messages until the history starts with a plain user turn, so
/// a size cap can never separate a tool call from its result.
#[must_use]
pub(super) fn trim_to_valid_start(messages: &[AgentChatMessage]) -> &[AgentChatMessage] {
    let start = messages
        .iter()
        .position(|m| m.role != "assistant" && m.tool_results.is_empty())
        .unwrap_or(0);
    &messages[start..]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::ai::AgentToolResultDto;

    fn args(v: Value) -> Value {
        v
    }

    #[test]
    fn rejects_unknown_tools_and_unknown_arguments() {
        assert!(validate_tool_call("drop_everything", &json!({})).is_err());
        let err = validate_tool_call(
            "run_read_query",
            &args(json!({"sql": "SELECT 1", "conn_id": "other"})),
        )
        .err()
        .unwrap_or_default();
        assert!(err.contains("conn_id"));
    }

    #[test]
    fn rejects_missing_required_and_wrong_types() {
        assert!(validate_tool_call("describe_table", &json!({})).is_err());
        assert!(validate_tool_call("describe_table", &json!({"table": 5})).is_err());
        assert!(validate_tool_call("run_read_query", &json!({"sql": "  "})).is_err());
        assert!(validate_tool_call("open_sql_console", &json!({"auto_run": "yes"})).is_err());
        assert!(
            validate_tool_call("open_table_tab", &json!({"table": "t", "view": "nope"})).is_err()
        );
    }

    #[test]
    fn row_change_tools_validate_their_shape() {
        let ok = json!({"table": "t", "pk_column": "id", "changes": [{"pk_value": 1, "values": {"a": 2}}]});
        assert!(validate_tool_call("propose_row_changes", &ok).is_ok());
        assert!(validate_tool_call(
            "propose_row_changes",
            &json!({"table": "t", "pk_column": "id", "changes": []})
        )
        .is_err());
        assert!(validate_tool_call(
            "propose_row_changes",
            &json!({"table": "t", "pk_column": "id", "changes": ["x"]})
        )
        .is_err());
        assert!(validate_tool_call("apply_row_changes", &json!({"token": "abc"})).is_ok());
        assert!(validate_tool_call("apply_row_changes", &json!({})).is_err());
    }

    #[test]
    fn accepts_valid_calls() {
        assert!(validate_tool_call("list_tables", &Value::Null).is_ok());
        assert!(
            validate_tool_call("open_table_tab", &json!({"table": "t", "view": "ddl"})).is_ok()
        );
        assert!(validate_tool_call(
            "open_sql_console",
            &json!({"sql": "SELECT 1", "auto_run": true})
        )
        .is_ok());
    }

    #[test]
    fn er_diagram_accepts_focus_and_view_controls() {
        assert!(validate_tool_call(
            "open_er_diagram",
            &json!({"table": "bots", "focus_depth": "all", "only_related": true,
                "view_mode": "keys", "layout": "radial"})
        )
        .is_ok());
        assert!(
            validate_tool_call("open_er_diagram", &json!({"focus_depth": "recursive"})).is_err()
        );
        assert!(validate_tool_call("open_er_diagram", &json!({"only_related": "yes"})).is_err());
        assert!(validate_tool_call("open_er_diagram", &json!({"layout": "unknown"})).is_err());
    }

    #[test]
    fn schemas_forbid_additional_properties_in_both_formats() {
        for t in openai_tools() {
            assert_eq!(
                t["function"]["parameters"]["additionalProperties"],
                json!(false)
            );
        }
        for t in claude_tools() {
            assert_eq!(t["input_schema"]["additionalProperties"], json!(false));
        }
        assert_eq!(openai_tools().len(), TOOLS.len());
    }

    fn call_msg() -> AgentChatMessage {
        AgentChatMessage {
            role: "assistant".into(),
            content: String::new(),
            tool_calls: vec![AgentToolCallDto {
                id: "c1".into(),
                name: "list_tables".into(),
                arguments: json!({}),
                error: None,
            }],
            tool_results: vec![],
        }
    }

    fn result_msg() -> AgentChatMessage {
        AgentChatMessage {
            role: "user".into(),
            content: String::new(),
            tool_calls: vec![],
            tool_results: vec![AgentToolResultDto {
                id: "c1".into(),
                content: "users".into(),
            }],
        }
    }

    #[test]
    fn openai_round_trip_keeps_call_ids() {
        let out = openai_native_messages("sys", &[call_msg(), result_msg()]);
        assert_eq!(out[1]["tool_calls"][0]["id"], "c1");
        assert_eq!(out[2]["role"], "tool");
        assert_eq!(out[2]["tool_call_id"], "c1");
    }

    #[test]
    fn claude_round_trip_keeps_call_ids() {
        let out = claude_native_messages(&[call_msg(), result_msg()]);
        assert_eq!(out[0]["content"][0]["type"], "tool_use");
        assert_eq!(out[0]["content"][0]["id"], "c1");
        assert_eq!(out[1]["content"][0]["type"], "tool_result");
        assert_eq!(out[1]["content"][0]["tool_use_id"], "c1");
    }

    #[test]
    fn text_mode_flattens_results_into_one_user_message() {
        let out = text_messages(&[call_msg(), result_msg()]);
        assert_eq!(out[0].1, "Calling tools: list_tables");
        assert!(out[1].1.contains("Call c1: users"));
        assert_eq!(out[1].0, "user");
    }

    #[test]
    fn trimming_never_starts_on_an_orphan_tool_result() {
        let msgs = [
            result_msg(),
            AgentChatMessage {
                role: "user".into(),
                content: "hi".into(),
                tool_calls: vec![],
                tool_results: vec![],
            },
        ];
        let trimmed = trim_to_valid_start(&msgs);
        assert_eq!(trimmed.len(), 1);
        assert_eq!(trimmed[0].content, "hi");
    }

    #[test]
    fn native_tools_only_on_official_endpoints_unless_the_profile_opts_in() {
        let mut t = ResolvedAiTarget {
            profile_id: "p".into(),
            provider: "openai".into(),
            model: "m".into(),
            api_key: String::new(),
            base_url: "https://api.openai.com/v1".into(),
            label: "l".into(),
            temperature: None,
            max_tokens: None,
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        };
        assert!(supports_native_tools(&t));
        t.base_url = "http://localhost:1234/v1".into();
        assert!(!supports_native_tools(&t), "local OpenAI-compatible server");
        t.native_tools = Some(true);
        assert!(supports_native_tools(&t), "explicit opt-in");
        t.provider = "ollama".into();
        assert!(!supports_native_tools(&t), "ollama never uses native tools");
        t.provider = "claude-api".into();
        t.native_tools = None;
        t.base_url = "https://api.anthropic.com".into();
        assert!(supports_native_tools(&t));
    }
}
