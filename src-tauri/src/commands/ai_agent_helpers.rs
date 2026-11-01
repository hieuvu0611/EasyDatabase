use super::*;

/// Extracts any `<think>...</think>` blocks from a model response and returns
/// `(Option<thinking_text>, remaining_text)`.
pub(crate) fn split_think_blocks(raw: &str) -> (Option<String>, String) {
    let mut thinking_chunks = Vec::new();
    let mut remaining = String::new();
    let mut rest = raw;

    while let Some(open_idx) = rest.find("<think>") {
        remaining.push_str(&rest[..open_idx]);
        let after_open = &rest[open_idx + "<think>".len()..];
        if let Some(close_idx) = after_open.find("</think>") {
            let chunk = after_open[..close_idx].trim();
            if !chunk.is_empty() {
                thinking_chunks.push(chunk.to_string());
            }
            rest = &after_open[close_idx + "</think>".len()..];
        } else {
            // Unclosed <think> tag: treat everything after last `{` as potential JSON if present
            let chunk = after_open.trim();
            if !chunk.is_empty() {
                thinking_chunks.push(chunk.to_string());
            }
            rest = "";
            break;
        }
    }
    remaining.push_str(rest);

    let thinking = if thinking_chunks.is_empty() {
        None
    } else {
        Some(thinking_chunks.join("\n\n"))
    };

    (thinking, remaining.trim().to_string())
}

/// Scans text (after `<think>` blocks are stripped) for a valid JSON object containing `"domains"`.
pub(crate) fn extract_layout_json_value(raw: &str) -> Option<serde_json::Value> {
    let clean = strip_markdown_fences(raw);
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&clean) {
        if val.get("domains").and_then(|d| d.as_array()).is_some() {
            return Some(val);
        }
    }

    // Scan balanced `{ ... }` candidates in case the model included prose or markdown fences
    let bytes = clean.as_bytes();
    for (start_idx, &ch) in bytes.iter().enumerate() {
        if ch != b'{' {
            continue;
        }
        let mut depth = 0i32;
        let mut in_str = false;
        let mut escaped = false;
        for (offset, &b) in bytes[start_idx..].iter().enumerate() {
            if in_str {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_str = false;
                }
                continue;
            }
            match b {
                b'"' => in_str = true,
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        let candidate = &clean[start_idx..=start_idx + offset];
                        if let Ok(val) = serde_json::from_str::<serde_json::Value>(candidate) {
                            if val.get("domains").and_then(|d| d.as_array()).is_some() {
                                return Some(val);
                            }
                        }
                        break;
                    }
                }
                _ => {}
            }
        }
    }

    None
}

pub(crate) fn build_er_layout_prompts(
    language: &str,
    schema_json: &str,
    custom_prompt: Option<&str>,
) -> (String, String) {
    let lang_instruction = if language == "vi" {
        "Write all \"thinking\" steps and domain \"reason\" descriptions in clear, natural Vietnamese (Tiếng Việt)."
    } else {
        "Write all \"thinking\" steps and domain \"reason\" descriptions in clear, concise English."
    };

    let trimmed_custom = custom_prompt.map(str::trim).filter(|p| !p.is_empty());

    let custom_rule = if trimmed_custom.is_some() {
        "\n6. CRITICAL USER INSTRUCTION: The user has provided specific layout/grouping instructions. You MUST prioritize and fulfill their request while ensuring every table from the input schema still appears in exactly one domain."
    } else {
        ""
    };

    let system = format!(
        "You are a Principal Database Architect organizing an Entity-Relationship (ER) diagram for maximum human readability.\n\
         Given a JSON summary of tables, primary keys, foreign keys, and columns, you must THINK step-by-step about the schema architecture and then group EVERY table into logical business domains/modules with explicit left-to-right hierarchical tiers.\n\
         {lang_instruction}\n\n\
         Rules:\n\
         1. Output ONLY a valid JSON object matching this exact schema (no markdown fences outside the JSON):\n\
            {{\n\
              \"thinking\": [\n\
                \"Step 1 (Hub & Root Entities): Identify the foundational master tables that other tables reference most...\",\n\
                \"Step 2 (Domain Partitioning): Explain why the schema is grouped into these specific business modules...\",\n\
                \"Step 3 (Left-to-Right Tier Positioning): Explain how tables are arranged from Tier 0 (root/master) -> Tier 1 (core) -> Tier 2 (detail/child) -> Tier 3 (join/log) to minimize crossing lines...\"\n\
              ],\n\
              \"recommended_layout_mode\": \"hierarchical\",\n\
              \"recommended_view_mode\": \"all\",\n\
              \"recommended_edge_style\": \"smoothstep\",\n\
              \"domains\": [\n\
                {{\n\
                  \"name\": \"Domain Name\",\n\
                  \"color\": \"#3b82f6\",\n\
                  \"reason\": \"Brief explanation of why these tables belong together and how they flow\",\n\
                  \"tables\": [\"root_table\", \"core_table\", \"child_table\", \"join_table\"],\n\
                  \"table_tiers\": {{\"root_table\": 0, \"core_table\": 1, \"child_table\": 2, \"join_table\": 3}}\n\
                }}\n\
              ]\n\
            }}\n\
            Note: \"recommended_layout_mode\" (\"hierarchical\" | \"grid\" | \"radial\"), \"recommended_view_mode\" (\"all\" | \"keys\" | \"compact\"), and \"recommended_edge_style\" (\"smoothstep\" | \"bezier\" | \"straight\") are optional fields you should set when the user's prompt or schema structure calls for a specific layout/view/edge mode.\n\
         2. Use distinct hex colors from this palette: [\"#3b82f6\", \"#8b5cf6\", \"#10b981\", \"#f59e0b\", \"#06b6d4\", \"#ec4899\", \"#f97316\", \"#6366f1\"].\n\
         3. Order domains from core foundational entities first (e.g. Users/Tenants/Auth), to primary business domains, to auxiliary/log domains last.\n\
         4. Within each domain's \"tables\" array, list parent/root tables first (tier 0) and dependent/child/join tables after (tier 1, 2, 3).\n\
         5. Every input table name MUST appear in exactly one domain using its exact original name.{custom_rule}"
    );

    let user_prompt = match trimmed_custom {
        Some(trimmed_prompt) => format!(
            "User custom layout instruction:\n\"\"\"\n{trimmed_prompt}\n\"\"\"\n\nAnalyze and organize the following database schema into a readable ER diagram layout following the user's instruction:\n{schema_json}"
        ),
        None => format!(
            "Analyze and organize the following database schema into a readable ER diagram layout with architectural thinking:\n{schema_json}"
        ),
    };

    (system, user_prompt)
}

pub(crate) fn parse_tool_call_json(raw_inner: &str, next_idx: usize) -> Option<AgentToolCallDto> {
    let clean = strip_markdown_fences(raw_inner);
    let val = serde_json::from_str::<serde_json::Value>(&clean)
        .ok()
        .or_else(|| {
            let start = clean.find('{')?;
            let end = clean.rfind('}')?;
            if end >= start {
                serde_json::from_str::<serde_json::Value>(&clean[start..=end]).ok()
            } else {
                None
            }
        })?;

    let name = val
        .get("name")
        .or_else(|| val.get("tool"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();

    let id = val
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("call_{next_idx}"));

    let arguments = match val
        .get("arguments")
        .or_else(|| val.get("args"))
        .or_else(|| val.get("input"))
        .or_else(|| val.get("parameters"))
    {
        Some(serde_json::Value::String(s)) => {
            serde_json::from_str::<serde_json::Value>(s).unwrap_or_else(|_| json!({}))
        }
        Some(other) if other.is_object() => other.clone(),
        _ => json!({}),
    };

    Some(AgentToolCallDto {
        id,
        name,
        arguments,
        error: None,
    })
}

/// Extracts all `<tool_call>...</tool_call>` blocks and ```` ```tool_call ... ``` ```` fenced
/// blocks from a model response and returns `(tool_calls, cleaned_text)`.
#[must_use]
pub(crate) fn extract_tool_calls(raw: &str) -> (Vec<AgentToolCallDto>, String) {
    let mut calls = Vec::new();
    let mut remaining = String::new();
    let mut rest = raw;

    loop {
        let xml_pos = rest.find("<tool_call>");
        let fence_pos = rest.find("```tool_call");

        let next_match = match (xml_pos, fence_pos) {
            (Some(x), Some(f)) => {
                if x <= f {
                    Some((x, true))
                } else {
                    Some((f, false))
                }
            }
            (Some(x), None) => Some((x, true)),
            (None, Some(f)) => Some((f, false)),
            (None, None) => None,
        };

        let Some((open_idx, is_xml)) = next_match else {
            break;
        };

        remaining.push_str(&rest[..open_idx]);
        if is_xml {
            let after_open = &rest[open_idx + "<tool_call>".len()..];
            if let Some(close_idx) = after_open.find("</tool_call>") {
                let inner = &after_open[..close_idx];
                if let Some(dto) = parse_tool_call_json(inner, calls.len() + 1) {
                    calls.push(dto);
                }
                rest = &after_open[close_idx + "</tool_call>".len()..];
            } else {
                if let Some(dto) = parse_tool_call_json(after_open, calls.len() + 1) {
                    calls.push(dto);
                } else {
                    remaining.push_str(&rest[open_idx..]);
                }
                rest = "";
                break;
            }
        } else {
            let after_open = &rest[open_idx + "```tool_call".len()..];
            if let Some(close_idx) = after_open.find("```") {
                let inner = &after_open[..close_idx];
                if let Some(dto) = parse_tool_call_json(inner, calls.len() + 1) {
                    calls.push(dto);
                }
                rest = &after_open[close_idx + 3..];
            } else {
                if let Some(dto) = parse_tool_call_json(after_open, calls.len() + 1) {
                    calls.push(dto);
                } else {
                    remaining.push_str(&rest[open_idx..]);
                }
                rest = "";
                break;
            }
        }
    }

    remaining.push_str(rest);
    (calls, remaining.trim().to_string())
}

#[must_use]
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_agent_system_prompt(
    db_type: Option<&str>,
    schema_context: Option<&str>,
    active_context: Option<&str>,
    custom_instructions: Option<&str>,
    agent_mode: Option<&str>,
    rules_context: Option<&str>,
    model_system_override: Option<&str>,
    native_tools: bool,
) -> String {
    let engine = match db_type.map(str::trim).filter(|s| !s.is_empty()) {
        Some("postgres") => "PostgreSQL",
        Some("mysql") => "MySQL",
        Some("mongodb") => "MongoDB",
        Some("redis") => "Redis",
        Some(other) => other,
        None => "SQL / Document Database",
    };

    let mut prompt = format!(
        "You are an expert Database Architect and Query Engineering AI Agent integrated inside the EasyDatabase IDE.\n\
         Target Database Engine: {engine}.\n\n\
         Guidelines & Rich Markdown Formatting:\n\
         - Help the user explore schemas, write accurate queries, debug errors, design migrations, and optimize query performance.\n\
         - Structure responses using rich GitHub-Flavored Markdown: clear headings (`##`, `###`), bullet/numbered lists, and GFM pipe tables (`| Column | Value |`) for comparisons, metrics, schema summaries, or query plans.\n\
         - Use GitHub callouts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`) to highlight index tips, performance insights, or destructive-query warnings.\n\
         - Reference database tables and columns using inline backticks (e.g. `users`, `orders.user_id`) so the IDE renders them as interactive schema chips.\n\
         - Always wrap executable SQL, MQL, or Redis commands in fenced markdown code blocks (e.g. ```sql or ```json) so the user can run them inline or open them in the SQL Console.\n\
         - When a database schema is attached below, use the exact table and column names from the schema and never invent non-existent columns.\n\
         - Be concise, structured, and practical."
    );

    let mode = agent_mode.map(str::trim).unwrap_or("ask");
    if matches!(mode, "supervised" | "auto-safe" | "full-auto") && native_tools {
        prompt.push_str(
            "\n\nEasyDatabase Interactive Agent Tools:\n\
             You can inspect the active database and control the EasyDatabase IDE workspace through the tools provided with this request; call them with their declared arguments only.\n\n\
             Tool & Skill usage rules:\n\
             - If the user explicitly pings a skill via `@\"<Skill Name>\"` (listed under Explicitly Invoked Skills), follow its instructions immediately.\n\
             - Otherwise, review the Available Skills Catalog (`name` + `description`) and call `use_skill` when a skill matches the user's goal.\n\
             - Briefly explain your plan before calling tools.\n\
             - After tool results are returned, synthesize a clear final answer or take the next step.",
        );
    } else if matches!(mode, "supervised" | "auto-safe" | "full-auto") {
        prompt.push_str(
            "\n\nEasyDatabase Interactive Agent Tool Protocol:\n\
             You can directly inspect the active database and control the EasyDatabase IDE workspace by emitting one or more `<tool_call>` blocks containing valid JSON:\n\
             <tool_call>{\"name\": \"<tool_name>\", \"arguments\": {...}}</tool_call>\n\n\
             Available tools:\n\
             - `list_tables`: `{}` — list all tables/collections in the active database.\n\
             - `describe_table`: `{\"table\": \"<table_name>\"}` — inspect columns, types, primary keys, foreign keys, and indexes of a table.\n\
             - `run_read_query`: `{\"sql\": \"<SELECT or read query>\", \"explanation\": \"<brief reason>\"}` — run a read-only query against the active connection to inspect actual data or query plans.\n\
             - `explain_query`: `{\"sql\": \"<one read statement>\", \"analyze\": true | false}` — get the execution plan of a read statement (analyze runs it read-only for real timings).\n\
             - `execute_write_query`: `{\"sql\": \"<INSERT/UPDATE/DELETE/DDL>\", \"explanation\": \"<impact summary>\"}` — execute a write/DDL statement (will prompt user for approval when required).\n\
             - `propose_row_changes`: `{\"table\": \"<table>\", \"pk_column\": \"<pk>\", \"changes\": [{\"pk_value\": <key>, \"values\": {\"<column>\": <new value>}}]}` — preview updates to existing rows by primary key (reads current rows, writes nothing) and get a single-use `token`.\n\
             - `apply_row_changes`: `{\"token\": \"<token from propose_row_changes>\"}` — apply a previewed change set (requires user approval; fails without writing if a row changed since the preview).\n\
             - `open_table_tab`: `{\"table\": \"<table_name>\", \"view\": \"table\" | \"structure\" | \"ddl\" | \"indexes\", \"filter\": \"<optional WHERE condition>\"}` — open a table tab directly in the user's IDE workspace.\n\
             - `open_sql_console`: `{\"sql\": \"<query>\", \"title\": \"<tab title>\", \"auto_run\": true | false}` — open a SQL Console tab with the given query.\n\
             - `open_er_diagram`: `{\"database\": \"<optional db/schema>\", \"table\": \"<optional focus table>\", \"focus_depth\": \"direct\" | \"all\", \"only_related\": true | false, \"view_mode\": \"all\" | \"keys\" | \"compact\", \"layout\": \"hierarchical\" | \"grid\" | \"radial\"}` — open or update the interactive ER diagram. For a request to review tables related to bots, call open_er_diagram with table=bots and focus_depth=direct; use all for the entire connected component. Use this tool instead of opening separate data tabs. Omit table and only_related to restore the full diagram. Only report success after the tool confirms it.\n\
             - `open_compare_sync`: `{}` — open the Schema & Data Compare/Sync workspace tab.\n\
             - `save_sql_snippet`: `{\"name\": \"<snippet name>\", \"sql\": \"<sql>\"}` — save a useful query to Saved Queries.\n\
             - `save_memory`: `{\"name\": \"<short title>\", \"content\": \"<rule or domain fact to remember>\"}` — persist a learned database rule or domain convention to Agent Memory.\n\
             - `use_skill`: `{\"name\": \"<skill_name>\"}` — load and activate a specialized playbook skill from the Available Skills Catalog when its `name` and `description` match the user's task.\n\n\
             Tool & Skill usage rules:\n\
             - If the user explicitly pings a skill via `@\"<Skill Name>\"` (listed under Explicitly Invoked Skills), follow its instructions immediately.\n\
             - Otherwise, review the Available Skills Catalog (`name` + `description`) and automatically apply or call `use_skill` when a skill matches the user's goal.\n\
             - Briefly explain your plan before emitting `<tool_call>` blocks.\n\
             - Emit only valid JSON inside `<tool_call>...</tool_call>`.\n\
             - After tool results are returned by the system, synthesize a clear final answer or take the next step.",
        );
    }

    if let Some(schema) = schema_context.map(str::trim).filter(|s| !s.is_empty()) {
        prompt.push_str("\n\nActive Database Schema (metadata only, no row data):\n");
        prompt.push_str(schema);
    }

    if let Some(active) = active_context.map(str::trim).filter(|s| !s.is_empty()) {
        prompt.push_str("\n\nActive Workspace Context:\n");
        prompt.push_str(active);
    }

    if let Some(rules) = rules_context.map(str::trim).filter(|s| !s.is_empty()) {
        prompt.push_str("\n\nActive Rules, Memories & Skills:\n");
        prompt.push_str(rules);
    }

    if let Some(model_sys) = model_system_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        prompt.push_str("\n\nModel Profile Instructions:\n");
        prompt.push_str(model_sys);
    }

    if let Some(custom) = custom_instructions.map(str::trim).filter(|s| !s.is_empty()) {
        prompt.push_str("\n\nCustom Agent Instructions:\n");
        prompt.push_str(custom);
    }

    prompt
}

pub(crate) async fn cancel_agent_request<T>(
    mut cancel: tokio::sync::watch::Receiver<bool>,
    request: impl std::future::Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    tokio::select! {
        biased;
        changed = cancel.changed() => {
            changed.map_err(|error| AppError::new(format!("Agent cancellation channel closed: {error}")))?;
            Err(AppError::new("Agent request cancelled"))
        }
        result = request => result,
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn agent_chat_impl(
    messages: Vec<AgentChatMessage>,
    schema_context: Option<String>,
    active_context: Option<String>,
    model_id: Option<String>,
    agent_system_prompt: Option<String>,
    db_type: Option<String>,
    agent_mode: Option<String>,
    rules_context: Option<String>,
) -> Result<AgentChatResponse, AppError> {
    let cleaned: Vec<AgentChatMessage> = messages
        .into_iter()
        .filter(|m| {
            !m.content.trim().is_empty() || !m.tool_calls.is_empty() || !m.tool_results.is_empty()
        })
        .collect();
    if cleaned.is_empty() {
        return Err(AppError::new("Chat message cannot be empty"));
    }

    let start_idx = cleaned.len().saturating_sub(MAX_AGENT_MESSAGES);
    let capped_messages = trim_to_valid_start(&cleaned[start_idx..]);

    let settings = load_ai_settings(model_id.as_deref(), true).await?;
    let preferred_model = model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            settings
                .ai
                .agent_model_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });
    let target = resolve_ai_target(&settings, preferred_model);

    let custom_instructions = agent_system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            settings
                .ai
                .agent_system_prompt
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            settings
                .ai
                .system_prompt_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });

    let wants_tools = matches!(
        agent_mode.as_deref().map(str::trim),
        Some("supervised" | "auto-safe" | "full-auto")
    );
    let mut native_tools = wants_tools && supports_native_tools(&target);
    let build_system = |native: bool| {
        build_agent_system_prompt(
            db_type.as_deref(),
            schema_context.as_deref(),
            active_context.as_deref(),
            custom_instructions,
            agent_mode.as_deref(),
            rules_context.as_deref(),
            target.system_prompt_override.as_deref(),
            native,
        )
    };

    let first = call_target_messages(
        &target,
        &build_system(native_tools),
        capped_messages,
        native_tools,
    )
    .await;
    let ai_res = match first {
        // OpenAI-compatible servers that predate `tools` answer 400: retry once in text mode.
        Err(e) if native_tools && e.to_string().contains(" 400") => {
            native_tools = false;
            call_target_messages(&target, &build_system(false), capped_messages, false).await?
        }
        other => other?,
    };
    let (inline_think, after_think) = split_think_blocks(&ai_res.content);
    let (extracted_calls, clean_content) = extract_tool_calls(&after_think);
    let mut tool_calls = ai_res.tool_calls;
    for mut call in extracted_calls {
        if tool_calls.iter().any(|existing| existing.id == call.id) {
            call.id = format!("call_{}", tool_calls.len() + 1);
        }
        tool_calls.push(call);
    }

    let reasoning = match (ai_res.reasoning, inline_think) {
        (Some(r), Some(t)) => Some(format!("{r}\n\n{t}")),
        (Some(r), None) => Some(r),
        (None, Some(t)) => Some(t),
        (None, None) => None,
    };

    Ok(AgentChatResponse {
        content: clean_content,
        reasoning,
        provider_label: ai_res.provider_label,
        model_id: target.profile_id,
        tool_calls: mark_invalid_calls(tool_calls),
        tool_mode: if native_tools { "native" } else { "text" }.to_string(),
    })
}

pub(crate) fn push_unique_model(list: &mut Vec<String>, model: &str) {
    let trimmed = model.trim();
    if !trimmed.is_empty() && !list.iter().any(|m| m == trimmed) {
        list.push(trimmed.to_string());
    }
}
