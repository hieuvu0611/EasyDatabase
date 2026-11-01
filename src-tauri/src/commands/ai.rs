use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::OnceLock;
use std::time::Duration;

use super::ai_tools::{
    claude_native_messages, claude_tools, mark_invalid_calls, openai_native_messages, openai_tools,
    supports_native_tools, text_messages, trim_to_valid_start,
};
use super::settings::{
    load_ai_provider_settings, load_ai_settings, load_settings_internal, AiModelProfile, Settings,
};
use crate::error::AppError;
use tauri::{Emitter, State};

// ── Multi-turn Agent Chat DTOs ────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
pub struct AgentChatMessage {
    pub role: String, // "user" | "assistant"
    pub content: String,
    /// Tool calls an assistant turn made (kept so the call IDs round-trip).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<AgentToolCallDto>,
    /// Results delivered on a user turn, one per `tool_calls[].id`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_results: Vec<AgentToolResultDto>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct AgentToolResultDto {
    pub id: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct AgentToolCallDto {
    pub id: String,
    pub name: String,
    pub arguments: serde_json::Value,
    /// Set when the call fails registry validation; the frontend reports it instead of executing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AgentChatResponse {
    pub content: String,
    pub reasoning: Option<String>,
    pub provider_label: String,
    pub model_id: String,
    #[serde(default)]
    pub tool_calls: Vec<AgentToolCallDto>,
    /// `"native"` when the provider's tool-calling API was used, `"text"` for the `<tool_call>` fallback.
    #[serde(default)]
    pub tool_mode: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AiModelTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub model: String,
    pub provider_label: String,
    pub reply_preview: String,
    pub message: String,
}

#[path = "ai_providers.rs"]
mod ai_providers;
pub(crate) use self::ai_providers::*;
#[path = "ai_agent_helpers.rs"]
mod ai_agent_helpers;
use self::ai_agent_helpers::*;

// ── System prompts ────────────────────────────────────────────────────────────

fn sql_generation_prompt(schema_context: &str) -> String {
    format!(
        "You are a SQL expert assistant for a PostgreSQL database tool.\n\
         The database schema is:\n\n\
         {schema_context}\n\n\
         Rules:\n\
         - Output ONLY the SQL query, nothing else.\n\
         - Do NOT wrap it in markdown fences or backticks.\n\
         - Do NOT add any explanation before or after the SQL.\n\
         - Use double-quoted identifiers for table and column names.\n\
         - End the query with a semicolon."
    )
}

fn sql_explain_prompt(schema_context: &str) -> String {
    format!(
        "You are a PostgreSQL expert. The database schema is:\n\n\
         {schema_context}\n\n\
         Explain the given SQL query in plain language, then list any optimization \
         suggestions or index hints. Be concise and practical. \
         Use plain text — no markdown headers or code fences."
    )
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Generate SQL from a natural-language prompt.
/// schema_context: compact string of table/column metadata. Never include row data.
#[tauri::command]
pub async fn generate_sql(prompt: String, schema_context: String) -> Result<String, AppError> {
    let settings = load_ai_settings(None, false).await?;
    let system = sql_generation_prompt(&schema_context);
    let raw = call_ai(&settings, &system, &prompt).await?;

    // Strip accidental markdown fences (model may add them despite the prompt)
    Ok(strip_markdown_fences(&raw))
}

/// Explain a SQL query in plain language and suggest optimizations.
#[tauri::command]
pub async fn explain_sql(sql: String, schema_context: String) -> Result<String, AppError> {
    let settings = load_ai_settings(None, false).await?;
    let system = sql_explain_prompt(&schema_context);
    let user_prompt = format!("Explain this SQL query:\n\n{sql}");
    call_ai(&settings, &system, &user_prompt).await
}

/// Generate filter conditions from natural language.
/// columns_json: JSON array of column info [{name, data_type}]
/// Returns: JSON array or JSON object string
#[tauri::command]
pub async fn generate_filters(
    prompt: String,
    columns_json: String,
    is_mongo: Option<bool>,
) -> Result<String, AppError> {
    let settings = load_ai_settings(None, false).await?;

    let system = if is_mongo.unwrap_or(false) {
        format!(
            "You are a MongoDB query filter generator. You generate queries matching the MongoDB Shell / MongoDB Compass format.\n\
             Available fields in the collection (with data types if known): {columns_json}\n\n\
             Generate a MongoDB query filter object from natural language. \
             Return ONLY a valid JSON object representing the filter query. \
             Examples of output:\n\
             - If user asks for active users: {{ \"status\": \"active\" }}\n\
             - If user asks for age greater than 18: {{ \"age\": {{ \"$gt\": 18 }} }}\n\
             - If user asks for a specific ObjectId: {{ \"_id\": {{ \"$oid\": \"507f1f77bcf86cd799439011\" }} }}\n\
             - If user asks for a regex match: {{ \"name\": {{ \"$regex\": \"pattern\", \"$options\": \"i\" }} }}\n\n\
             Rules:\n\
             - Return ONLY the JSON object, no explanation, no markdown.\n\
             - Use field names exactly as provided.\n\
             - If the user references specific types like ObjectId or ISODate, map them to their corresponding MongoDB Extended JSON (EJSON) representation, e.g. {{ \"$oid\": \"...\" }} or {{ \"$date\": \"...\" }}.\n\
             - Output {{}} if no filters can be inferred."
        )
    } else {
        format!(
            "You are a database filter generator.\n\
             Available columns (JSON): {columns_json}\n\n\
             Generate filter conditions from natural language. \
             Return ONLY a JSON array with objects like:\n\
             [{{\"column\": \"email\", \"operator\": \"LIKE\", \"value\": \"%gmail%\"}}]\n\n\
             Available operators: =, !=, >, >=, <, <=, LIKE, ILIKE, IS NULL, IS NOT NULL\n\
             Rules:\n\
             - Return ONLY the JSON array, no explanation, no markdown.\n\
             - Use column names exactly as provided.\n\
             - For IS NULL / IS NOT NULL, set value to \"\".\n\
             - For LIKE patterns, add % wildcards where appropriate.\n\
             - Output [] if no filters can be inferred."
        )
    };

    let raw = call_ai(&settings, &system, &prompt).await?;
    // Strip markdown fences
    let clean = strip_markdown_fences(&raw);
    // Validate it parses as JSON before returning
    serde_json::from_str::<serde_json::Value>(&clean)
        .map_err(|_| AppError::new("AI returned invalid JSON for filters"))?;
    Ok(clean)
}

/// Complete a partial SQL query (for in-editor autocomplete via Ctrl+Space).
/// Returns only the completion — not a repetition of `partial_sql`.
#[tauri::command]
pub async fn complete_sql(partial_sql: String, schema_context: String) -> Result<String, AppError> {
    let settings = load_ai_settings(None, false).await?;
    let system = format!(
        "You are a SQL autocomplete engine for PostgreSQL.\n\
         Database schema:\n{schema_context}\n\n\
         Rules:\n\
         - Output ONLY the completion that should be inserted at the cursor.\n\
         - Do NOT repeat any text that the user has already typed.\n\
         - Do NOT add explanations, markdown fences, or backticks.\n\
         - Keep it concise — typically a clause, column list, or condition.\n\
         - End SELECT queries with a semicolon."
    );
    let raw = call_ai(&settings, &system, &partial_sql).await?;
    Ok(strip_markdown_fences(&raw))
}

fn sql_fix_prompt(schema_context: &str) -> String {
    format!(
        "You are a SQL expert database assistant.\n\
         The database schema is:\n\n\
         {schema_context}\n\n\
         A user ran a SQL query and got an error.\n\
         Your task is to fix the query so that it executes correctly.\n\n\
         Rules:\n\
         - Output ONLY the corrected SQL query, nothing else.\n\
         - Do NOT wrap it in markdown fences or backticks.\n\
         - Do NOT add any explanations."
    )
}

#[tauri::command]
pub async fn fix_sql_error(
    sql: String,
    error: String,
    schema_context: String,
) -> Result<String, AppError> {
    let settings = load_ai_settings(None, false).await?;
    let system = sql_fix_prompt(&schema_context);
    let user_prompt =
        format!("SQL Query:\n{sql}\n\nError Message:\n{error}\n\nPlease fix the SQL query.");
    let raw = call_ai(&settings, &system, &user_prompt).await?;
    Ok(strip_markdown_fences(&raw))
}

/// Check if Ollama is reachable at the configured URL.
#[tauri::command]
pub async fn check_ollama() -> Result<bool, AppError> {
    let settings = load_settings_internal().await?;
    let url = format!("{}/api/tags", settings.ai.ollama_url.trim_end_matches('/'));
    let client = ai_client()?;
    Ok(client
        .get(&url)
        .timeout(OLLAMA_CHECK_TIMEOUT)
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false))
}

/// Analyze database tables & foreign keys using the configured AI provider and group them
/// into logical business domains with architectural thinking, ordering, and color coding.
#[tauri::command]
pub async fn ai_arrange_er_layout(
    schema_json: String,
    custom_prompt: Option<String>,
) -> Result<String, AppError> {
    let settings = load_ai_settings(None, false).await?;
    let (system, user_prompt) =
        build_er_layout_prompts(&settings.language, &schema_json, custom_prompt.as_deref());
    let ai_res = call_ai_detailed(&settings, &system, &user_prompt).await?;
    let (inline_think, without_think) = split_think_blocks(&ai_res.content);

    let mut parsed = extract_layout_json_value(&without_think)
        .or_else(|| extract_layout_json_value(&ai_res.content))
        .ok_or_else(|| {
            AppError::new("AI returned a response without a valid \"domains\" layout JSON object")
        })?;

    // Combine native reasoning + <think> blocks + JSON "thinking" array/string into a clean list of steps
    let mut thinking_steps: Vec<String> = Vec::new();
    if let Some(native_r) = ai_res.reasoning {
        for line in native_r.lines().map(str::trim).filter(|l| !l.is_empty()) {
            thinking_steps.push(line.to_string());
        }
    }
    if let Some(inline_t) = inline_think {
        for line in inline_t.lines().map(str::trim).filter(|l| !l.is_empty()) {
            thinking_steps.push(line.to_string());
        }
    }
    if let Some(json_thinking) = parsed.get("thinking") {
        if let Some(arr) = json_thinking.as_array() {
            for item in arr {
                if let Some(s) = item.as_str() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        thinking_steps.push(trimmed.to_string());
                    }
                }
            }
        } else if let Some(s) = json_thinking.as_str() {
            for line in s.lines().map(str::trim).filter(|l| !l.is_empty()) {
                thinking_steps.push(line.to_string());
            }
        }
    }

    if let Some(obj) = parsed.as_object_mut() {
        obj.insert("provider".to_string(), json!(ai_res.provider_label));
        obj.insert("thinking_steps".to_string(), json!(thinking_steps));
        if let Some(p) = custom_prompt
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())
        {
            obj.insert("applied_prompt".to_string(), json!(p));
        }
    }

    serde_json::to_string(&parsed)
        .map_err(|e| AppError::new(format!("Failed to serialize AI layout response: {e}")))
}

/// Multi-turn IDE Agent Chat command with per-message model selection, tool calls, and schema/workspace context.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_chat(
    messages: Vec<AgentChatMessage>,
    schema_context: Option<String>,
    active_context: Option<String>,
    model_id: Option<String>,
    agent_system_prompt: Option<String>,
    db_type: Option<String>,
    agent_mode: Option<String>,
    rules_context: Option<String>,
    request_id: String,
    window: tauri::Window,
    state: State<'_, crate::state::AppState>,
) -> Result<AgentChatResponse, AppError> {
    let (registration, cancel, _) = state.agent_cancellations.register(&request_id)?;
    window
        .emit("agent-chat-ready", &request_id)
        .map_err(|error| {
            AppError::new(format!("Failed to register agent cancellation: {error}"))
        })?;
    let _registration = registration;
    cancel_agent_request(
        cancel,
        agent_chat_impl(
            messages,
            schema_context,
            active_context,
            model_id,
            agent_system_prompt,
            db_type,
            agent_mode,
            rules_context,
        ),
    )
    .await
}

#[tauri::command]
pub fn cancel_agent_chat(
    request_id: String,
    state: State<'_, crate::state::AppState>,
) -> Result<(), AppError> {
    if state.agent_cancellations.cancel(&request_id) {
        Ok(())
    } else {
        Err(AppError::new("Agent request is no longer running"))
    }
}

/// Live model discovery across OpenAI-compatible (`/v1/models`), Anthropic (`/v1/models`), and Ollama (`/api/tags`).
#[tauri::command]
pub async fn fetch_provider_models(
    provider: String,
    base_url: String,
    api_key: String,
    profile_id: Option<String>,
) -> Result<Vec<String>, AppError> {
    let mut resolved_key = api_key.trim().to_string();
    let mut resolved_base = base_url.trim().to_string();

    if resolved_key.is_empty() || resolved_key == "KEYCHAIN_STORED" || resolved_base.is_empty() {
        {
            let settings = if provider.trim() != "ollama"
                && (resolved_key.is_empty() || resolved_key == "KEYCHAIN_STORED")
            {
                load_ai_provider_settings(profile_id.as_deref(), &provider).await?
            } else {
                load_settings_internal().await?
            };
            if let Some(pid) = profile_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if let Some(prof) = settings.ai.models.iter().find(|m| m.id == pid) {
                    if (resolved_key.is_empty() || resolved_key == "KEYCHAIN_STORED")
                        && !prof.api_key.trim().is_empty()
                    {
                        resolved_key = prof.api_key.trim().to_string();
                    }
                    if resolved_base.is_empty() && !prof.base_url.trim().is_empty() {
                        resolved_base = prof.base_url.trim().to_string();
                    }
                }
            }
            if resolved_key.is_empty() || resolved_key == "KEYCHAIN_STORED" {
                match provider.trim() {
                    "claude-api" => {
                        resolved_key = settings.ai.claude_api_key.trim().to_string();
                    }
                    "openai" => {
                        resolved_key = settings.ai.openai_api_key.trim().to_string();
                    }
                    _ => {}
                }
            }
            if resolved_base.is_empty() {
                match provider.trim() {
                    "ollama" => {
                        resolved_base = settings.ai.ollama_url.trim().to_string();
                    }
                    "claude-api" => {
                        resolved_base = "https://api.anthropic.com".to_string();
                    }
                    _ => {
                        resolved_base = settings.ai.openai_base_url.trim().to_string();
                    }
                }
            }
        }
    }

    let client = ai_client()?;
    let fetch_timeout = Duration::from_secs(15);

    match provider.trim() {
        "ollama" => {
            let base = if resolved_base.is_empty() {
                "http://localhost:11434"
            } else {
                resolved_base.trim_end_matches('/')
            };
            let url = format!("{base}/api/tags");
            let mut models = Vec::new();
            if let Ok(resp) = client.get(&url).timeout(fetch_timeout).send().await {
                if resp.status().is_success() {
                    if let Ok(val) = resp.json::<serde_json::Value>().await {
                        if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
                            for item in arr {
                                if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                                    push_unique_model(&mut models, name);
                                }
                            }
                        }
                    }
                }
            }
            if models.is_empty() {
                for fallback in [
                    "qwen2.5-coder:32b",
                    "qwen2.5-coder:14b",
                    "qwen2.5-coder:7b",
                    "llama3.3:70b",
                    "llama3.1:8b",
                    "deepseek-r1:14b",
                    "codellama:13b",
                ] {
                    push_unique_model(&mut models, fallback);
                }
            }
            Ok(models)
        }
        "claude-api" => {
            let curated = [
                "claude-opus-4-6",
                "claude-sonnet-4-6",
                "claude-sonnet-4-5",
                "claude-haiku-4-5",
                "claude-3-7-sonnet-latest",
                "claude-3-5-haiku-latest",
            ];
            let mut models = Vec::new();
            if !resolved_key.is_empty() && resolved_key != "KEYCHAIN_STORED" {
                let base = if resolved_base.is_empty() {
                    "https://api.anthropic.com"
                } else {
                    resolved_base
                        .trim_end_matches('/')
                        .trim_end_matches("/v1/messages")
                        .trim_end_matches("/v1")
                };
                let url = format!("{base}/v1/models");
                let resp = client
                    .get(&url)
                    .timeout(fetch_timeout)
                    .header("x-api-key", &resolved_key)
                    .header("anthropic-version", "2023-06-01")
                    .send()
                    .await
                    .map_err(|e| AppError::new(format!("Failed to contact Claude API: {e}")))?;

                if !resp.status().is_success() {
                    let status = resp.status();
                    let text = resp.text().await.unwrap_or_default();
                    return Err(AppError::new(format!("Claude API error {status}: {text}")));
                }
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
                        for item in arr {
                            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                                push_unique_model(&mut models, id);
                            }
                        }
                    }
                }
            }
            for slug in curated {
                push_unique_model(&mut models, slug);
            }
            Ok(models)
        }
        _ => {
            let base = if resolved_base.is_empty() {
                "https://api.openai.com/v1"
            } else {
                resolved_base
                    .trim_end_matches('/')
                    .trim_end_matches("/chat/completions")
            };
            let is_local = base.contains("localhost") || base.contains("127.0.0.1");
            if (resolved_key.is_empty() || resolved_key == "KEYCHAIN_STORED") && !is_local {
                return Err(AppError::new(
                    "API key is required to fetch models from this provider.",
                ));
            }
            let url = if base.ends_with("/models") {
                base.to_string()
            } else {
                format!("{base}/models")
            };
            let mut req = client.get(&url).timeout(fetch_timeout);
            if !resolved_key.is_empty() && resolved_key != "KEYCHAIN_STORED" {
                req = req.header("Authorization", format!("Bearer {resolved_key}"));
            }
            let resp = req
                .send()
                .await
                .map_err(|e| AppError::new(format!("Failed to fetch models: {e}")))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let text = resp.text().await.unwrap_or_default();
                return Err(AppError::new(format!(
                    "Provider models endpoint returned {status}: {text}"
                )));
            }

            let val: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| AppError::new(format!("Failed to parse models response: {e}")))?;

            let mut models = Vec::new();
            if let Some(arr) = val
                .get("data")
                .and_then(|v| v.as_array())
                .or_else(|| val.as_array())
            {
                for item in arr {
                    if let Some(id) = item
                        .get("id")
                        .or_else(|| item.get("name"))
                        .and_then(|v| v.as_str())
                    {
                        push_unique_model(&mut models, id);
                    }
                }
            }
            Ok(models)
        }
    }
}

/// Connectivity & latency check for a single `AiModelProfile`.
fn target_for_profile_test(settings: &Settings, mut profile: AiModelProfile) -> ResolvedAiTarget {
    if profile.api_key.trim().is_empty() || profile.api_key.trim() == "KEYCHAIN_STORED" {
        profile.api_key = settings
            .ai
            .models
            .iter()
            .find(|existing| existing.id == profile.id)
            .map(|existing| existing.api_key.clone())
            .filter(|key| key.trim() != "KEYCHAIN_STORED")
            .unwrap_or_default();
    }
    target_from_profile(settings, &profile)
}

#[tauri::command]
pub async fn test_ai_model_profile(profile: AiModelProfile) -> Result<AiModelTestResult, AppError> {
    let settings =
        if profile.api_key.trim().is_empty() || profile.api_key.trim() == "KEYCHAIN_STORED" {
            load_ai_provider_settings(Some(&profile.id), &profile.provider).await?
        } else {
            load_settings_internal().await?
        };
    let target = target_for_profile_test(&settings, profile);
    let started = std::time::Instant::now();
    let messages = [AgentChatMessage {
        role: "user".to_string(),
        content: "Reply with the single word OK.".to_string(),
        ..Default::default()
    }];
    let res = call_target_messages(
        &target,
        "You are a connectivity check. Reply with OK.",
        &messages,
        false,
    )
    .await?;
    let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let (_, clean) = split_think_blocks(&res.content);
    let preview: String = clean.chars().take(120).collect();

    let reply_preview = if preview.trim().is_empty() {
        "OK".to_string()
    } else {
        preview.trim().to_string()
    };
    let message = format!("{} — {}", target.label, reply_preview);

    Ok(AiModelTestResult {
        ok: true,
        latency_ms,
        model: target.model,
        provider_label: target.label,
        reply_preview,
        message,
    })
}

/// Opens or focuses a detached native window for the EasyDatabase AI Agent (`?agent_popout=1`).
#[tauri::command]
pub async fn open_agent_popout_window(app: tauri::AppHandle) -> Result<String, AppError> {
    use tauri::Manager;

    let label = "agent-popout".to_string();
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(label);
    }

    tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::App("index.html?agent_popout=1".into()),
    )
    .title("EasyDatabase — AI Agent")
    .inner_size(560.0, 840.0)
    .min_inner_size(380.0, 520.0)
    .resizable(true)
    .build()
    .map_err(|e| AppError::new(format!("Failed to open AI Agent popout window: {e}")))?;

    Ok(label)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
#[path = "ai_tests.rs"]
mod tests;
