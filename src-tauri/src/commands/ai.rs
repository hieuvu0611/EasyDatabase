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

#[derive(Clone, PartialEq)]
pub(crate) struct ResolvedAiTarget {
    pub profile_id: String,
    pub provider: String, // "openai" | "claude-api" | "ollama"
    pub model: String,
    pub api_key: String,
    pub base_url: String,
    pub label: String,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    pub reasoning_effort: Option<String>,
    pub system_prompt_override: Option<String>,
    /// Profile-level override for native tool calling (see `supports_native_tools`).
    pub native_tools: Option<bool>,
}

impl std::fmt::Debug for ResolvedAiTarget {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedAiTarget")
            .field("profile_id", &self.profile_id)
            .field("provider", &self.provider)
            .field("model", &self.model)
            .field("api_key", &"<redacted>")
            .field("base_url", &self.base_url)
            .field("label", &self.label)
            .field("temperature", &self.temperature)
            .field("max_tokens", &self.max_tokens)
            .field("reasoning_effort", &self.reasoning_effort)
            .field("system_prompt_override", &self.system_prompt_override)
            .finish()
    }
}

// ── API response structs ──────────────────────────────────────────────────────

#[derive(Deserialize)]
struct ClaudeResponse {
    content: Vec<ClaudeContent>,
}

#[derive(Deserialize)]
struct ClaudeContent {
    #[serde(rename = "type")]
    content_type: String,
    text: Option<String>,
    thinking: Option<String>,
    id: Option<String>,
    name: Option<String>,
    input: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct OllamaResponse {
    message: OllamaMessage,
}

#[derive(Deserialize)]
struct OllamaMessage {
    content: String,
}

struct AiCallResult {
    provider_label: String,
    content: String,
    reasoning: Option<String>,
    tool_calls: Vec<AgentToolCallDto>,
}

// ── Shared HTTP client with timeout ──────────────────────────────────────────

const CLOUD_AI_TIMEOUT: Duration = Duration::from_secs(120);
const OLLAMA_CHAT_TIMEOUT: Duration = Duration::from_secs(120); // local models are slower
const OLLAMA_CHECK_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_AGENT_MESSAGES: usize = 30;

static AI_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

/// Process-wide HTTP client (connection pool + TLS config reused across calls).
/// Timeouts are set per request with `RequestBuilder::timeout`.
fn ai_client() -> Result<&'static reqwest::Client, AppError> {
    AI_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| AppError::new(format!("Failed to create HTTP client: {e}")))
}

// ── Target model resolution ──────────────────────────────────────────────────

#[must_use]
fn target_from_profile(settings: &Settings, profile: &AiModelProfile) -> ResolvedAiTarget {
    let provider = profile.provider.trim().to_string();
    let model = if !profile.model.trim().is_empty() {
        profile.model.trim().to_string()
    } else {
        match provider.as_str() {
            "claude-api" => "claude-sonnet-4-5".to_string(),
            "ollama" => settings.ai.ollama_model.trim().to_string(),
            _ => settings.ai.openai_model.trim().to_string(),
        }
    };

    let base_url = if !profile.base_url.trim().is_empty() {
        profile.base_url.trim().to_string()
    } else {
        match provider.as_str() {
            "claude-api" => "https://api.anthropic.com".to_string(),
            "ollama" => settings.ai.ollama_url.trim().to_string(),
            _ => settings.ai.openai_base_url.trim().to_string(),
        }
    };

    let api_key = if !profile.api_key.trim().is_empty() {
        profile.api_key.trim().to_string()
    } else if provider == "claude-api" && !settings.ai.claude_api_key.trim().is_empty() {
        settings.ai.claude_api_key.trim().to_string()
    } else if provider == "openai"
        && !settings.ai.openai_api_key.trim().is_empty()
        && (base_url.is_empty()
            || base_url == settings.ai.openai_base_url.trim()
            || base_url == "https://api.openai.com/v1")
    {
        settings.ai.openai_api_key.trim().to_string()
    } else {
        String::new()
    };

    let label = if !profile.name.trim().is_empty() {
        format!("{} · {model}", profile.name.trim())
    } else {
        match provider.as_str() {
            "claude-api" => format!("Claude · {model}"),
            "ollama" => format!("Ollama · {model}"),
            _ => format!("OpenAI · {model}"),
        }
    };

    ResolvedAiTarget {
        profile_id: profile.id.clone(),
        provider,
        model,
        api_key,
        base_url,
        label,
        temperature: profile.temperature,
        max_tokens: profile.max_tokens,
        reasoning_effort: profile.reasoning_effort.clone(),
        system_prompt_override: profile.system_prompt_override.clone(),
        native_tools: profile.native_tools,
    }
}

#[must_use]
pub(crate) fn resolve_ai_target(
    settings: &Settings,
    model_id_override: Option<&str>,
) -> ResolvedAiTarget {
    if let Some(id) = model_id_override.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(profile) = settings.ai.models.iter().find(|m| m.id == id) {
            return target_from_profile(settings, profile);
        }
    }

    if let Some(def_id) = settings
        .ai
        .default_model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(profile) = settings
            .ai
            .models
            .iter()
            .find(|m| m.id == def_id && m.enabled)
        {
            let target = target_from_profile(settings, profile);
            if !target.api_key.is_empty() || target.provider == "ollama" {
                return target;
            }
        }
    }

    for profile in settings.ai.models.iter().filter(|m| m.enabled) {
        let target = target_from_profile(settings, profile);
        if !target.api_key.is_empty() || target.provider == "ollama" {
            return target;
        }
    }

    let has_openai_key = !settings.ai.openai_api_key.trim().is_empty();
    let has_claude_key = !settings.ai.claude_api_key.trim().is_empty();
    if !has_openai_key && !has_claude_key && settings.ai.backend != "ollama" {
        if let Some(def_id) = settings
            .ai
            .default_model_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Some(profile) = settings
                .ai
                .models
                .iter()
                .find(|m| m.id == def_id && m.enabled)
            {
                return target_from_profile(settings, profile);
            }
        }
        if let Some(first_enabled) = settings.ai.models.iter().find(|m| m.enabled) {
            return target_from_profile(settings, first_enabled);
        }
    }
    let effective_backend = match settings.ai.backend.as_str() {
        "openai" if !has_openai_key && has_claude_key => "claude-api",
        "claude-api" if !has_claude_key && has_openai_key => "openai",
        other => other,
    };

    match effective_backend {
        "ollama" => {
            let model = if settings.ai.ollama_model.trim().is_empty() {
                "llama3.1".to_string()
            } else {
                settings.ai.ollama_model.trim().to_string()
            };
            ResolvedAiTarget {
                profile_id: "legacy-ollama".to_string(),
                provider: "ollama".to_string(),
                label: format!("Ollama · {model}"),
                model,
                api_key: String::new(),
                base_url: settings.ai.ollama_url.trim().to_string(),
                temperature: None,
                max_tokens: None,
                reasoning_effort: None,
                system_prompt_override: None,
                native_tools: None,
            }
        }
        "claude-api" => ResolvedAiTarget {
            profile_id: "legacy-claude".to_string(),
            provider: "claude-api".to_string(),
            model: "claude-sonnet-4-5".to_string(),
            api_key: settings.ai.claude_api_key.trim().to_string(),
            base_url: "https://api.anthropic.com".to_string(),
            label: "Claude · claude-sonnet-4-5".to_string(),
            temperature: None,
            max_tokens: None,
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        },
        _ => {
            let model = if settings.ai.openai_model.trim().is_empty() {
                "gpt-4o".to_string()
            } else {
                settings.ai.openai_model.trim().to_string()
            };
            ResolvedAiTarget {
                profile_id: "legacy-openai".to_string(),
                provider: "openai".to_string(),
                label: format!("OpenAI · {model}"),
                model,
                api_key: settings.ai.openai_api_key.trim().to_string(),
                base_url: settings.ai.openai_base_url.trim().to_string(),
                temperature: None,
                max_tokens: None,
                reasoning_effort: None,
                system_prompt_override: None,
                native_tools: None,
            }
        }
    }
}

#[must_use]
fn is_reasoning_model(model_name: &str) -> bool {
    let lower = model_name.trim().to_ascii_lowercase();
    lower.starts_with("o1")
        || lower.starts_with("o3")
        || lower.starts_with("o4")
        || lower.contains("reasoner")
}

// ── Core AI call helpers ──────────────────────────────────────────────────────

async fn call_claude_messages(
    target: &ResolvedAiTarget,
    system: &str,
    messages: &[AgentChatMessage],
    native_tools: bool,
) -> Result<AiCallResult, AppError> {
    let api_key = target.api_key.trim();
    if api_key.is_empty() {
        return Err(AppError::new(
            "Claude API key is not configured. Open Settings (⚙) to add it.",
        ));
    }

    let base = target.base_url.trim().trim_end_matches('/');
    let url = if base.is_empty() || base == "https://api.anthropic.com" {
        "https://api.anthropic.com/v1/messages".to_string()
    } else if base.ends_with("/v1/messages") {
        base.to_string()
    } else {
        format!("{base}/v1/messages")
    };

    let model_name = if target.model.trim().is_empty() {
        "claude-sonnet-4-5"
    } else {
        target.model.trim()
    };

    let msg_json: Vec<serde_json::Value> = if native_tools {
        claude_native_messages(messages)
    } else {
        text_messages(messages)
            .into_iter()
            .map(|(role, content)| json!({"role": role, "content": content}))
            .collect()
    };

    let max_tokens = target.max_tokens.filter(|&n| n > 0).unwrap_or(4096);
    let client = ai_client()?;
    let mut body = json!({
        "model": model_name,
        "max_tokens": max_tokens,
        "system": system,
        "messages": msg_json
    });
    if native_tools {
        body["tools"] = json!(claude_tools());
    }
    if !is_reasoning_model(model_name) {
        if let Some(temp) = target.temperature {
            body["temperature"] = json!(temp);
        }
    }

    let resp = client
        .post(&url)
        .timeout(CLOUD_AI_TIMEOUT)
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::new(format!("Request failed: {e}")))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(AppError::new(format!("Claude API error {status}: {text}")));
    }

    let parsed: ClaudeResponse = resp
        .json()
        .await
        .map_err(|e| AppError::new(format!("Failed to parse Claude response: {e}")))?;

    let mut text_parts = Vec::new();
    let mut thinking_parts = Vec::new();
    let mut tool_calls = Vec::new();
    for block in parsed.content {
        if block.content_type == "thinking" {
            if let Some(t) = block.thinking.or(block.text) {
                if !t.trim().is_empty() {
                    thinking_parts.push(t.trim().to_string());
                }
            }
        } else if block.content_type == "text" {
            if let Some(t) = block.text {
                text_parts.push(t);
            }
        } else if block.content_type == "tool_use" {
            if let Some(name) = block
                .name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
            {
                let id = block
                    .id
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("call_{}", tool_calls.len() + 1));
                let arguments = block.input.unwrap_or_else(|| json!({}));
                tool_calls.push(AgentToolCallDto {
                    id,
                    name,
                    arguments,
                    error: None,
                });
            }
        }
    }

    Ok(AiCallResult {
        provider_label: target.label.clone(),
        content: text_parts.join("").trim().to_string(),
        reasoning: if thinking_parts.is_empty() {
            None
        } else {
            Some(thinking_parts.join("\n\n"))
        },
        tool_calls,
    })
}

async fn call_ollama_messages(
    target: &ResolvedAiTarget,
    system: &str,
    messages: &[AgentChatMessage],
) -> Result<AiCallResult, AppError> {
    let base = if target.base_url.trim().is_empty() {
        "http://localhost:11434"
    } else {
        target.base_url.trim().trim_end_matches('/')
    };
    let url = format!("{base}/api/chat");
    let model_name = if target.model.trim().is_empty() {
        "llama3.1"
    } else {
        target.model.trim()
    };

    let mut msg_json = Vec::with_capacity(messages.len().saturating_add(1));
    msg_json.push(json!({"role": "system", "content": system}));
    for (role, content) in text_messages(messages) {
        msg_json.push(json!({"role": role, "content": content}));
    }

    let client = ai_client()?;
    let mut body = json!({
        "model": model_name,
        "stream": false,
        "messages": msg_json
    });
    let mut options = serde_json::Map::new();
    if !is_reasoning_model(model_name) {
        if let Some(temp) = target.temperature {
            options.insert("temperature".to_string(), json!(temp));
        }
    }
    if let Some(max_tok) = target.max_tokens.filter(|&n| n > 0) {
        options.insert("num_predict".to_string(), json!(max_tok));
    }
    if !options.is_empty() {
        body["options"] = serde_json::Value::Object(options);
    }

    let resp = client
        .post(&url)
        .timeout(OLLAMA_CHAT_TIMEOUT)
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::new(format!("Ollama request failed: {e}. Is Ollama running?")))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(AppError::new(format!("Ollama error {status}: {text}")));
    }

    let parsed: OllamaResponse = resp
        .json()
        .await
        .map_err(|e| AppError::new(format!("Failed to parse Ollama response: {e}")))?;

    Ok(AiCallResult {
        provider_label: target.label.clone(),
        content: parsed.message.content.trim().to_string(),
        reasoning: None,
        tool_calls: Vec::new(),
    })
}

/// OpenAI-compatible chat completions (OpenAI, DeepSeek, OpenRouter, LM Studio, etc.).
async fn call_openai_messages(
    target: &ResolvedAiTarget,
    system: &str,
    messages: &[AgentChatMessage],
    native_tools: bool,
) -> Result<AiCallResult, AppError> {
    let api_key = target.api_key.trim();
    if api_key.is_empty() {
        return Err(AppError::new(
            "OpenAI API key is not configured. Open Settings (⚙) to add it.",
        ));
    }

    let base = if target.base_url.trim().is_empty() {
        "https://api.openai.com/v1"
    } else {
        target.base_url.trim().trim_end_matches('/')
    };
    let url = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };
    let model_name = if target.model.trim().is_empty() {
        "gpt-4o"
    } else {
        target.model.trim()
    };

    let msg_json = if native_tools {
        openai_native_messages(system, messages)
    } else {
        let mut out = vec![json!({"role": "system", "content": system})];
        out.extend(
            text_messages(messages)
                .into_iter()
                .map(|(role, content)| json!({"role": role, "content": content})),
        );
        out
    };

    let client = ai_client()?;
    let mut body = json!({
        "model": model_name,
        "messages": msg_json
    });
    if native_tools {
        body["tools"] = json!(openai_tools());
    }
    if let Some(max_tok) = target.max_tokens.filter(|&n| n > 0) {
        body["max_tokens"] = json!(max_tok);
    }
    if is_reasoning_model(model_name) {
        if let Some(effort) = target
            .reasoning_effort
            .as_deref()
            .map(str::trim)
            .filter(|e| matches!(*e, "low" | "medium" | "high"))
        {
            body["reasoning_effort"] = json!(effort);
        }
    } else if let Some(temp) = target.temperature {
        body["temperature"] = json!(temp);
    }

    let resp = client
        .post(&url)
        .timeout(CLOUD_AI_TIMEOUT)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::new(format!("OpenAI request failed: {e}")))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(AppError::new(format!("OpenAI API error {status}: {text}")));
    }

    let parsed: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| AppError::new(format!("Failed to parse response: {e}")))?;

    let msg = &parsed["choices"][0]["message"];
    let mut tool_calls = Vec::new();
    if let Some(tc_arr) = msg.get("tool_calls").and_then(|v| v.as_array()) {
        for (idx, tc) in tc_arr.iter().enumerate() {
            let func = tc.get("function").unwrap_or(tc);
            let Some(name) = func
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let id = tc
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("call_{}", idx + 1));
            let arguments = match func.get("arguments") {
                Some(serde_json::Value::String(s)) => {
                    serde_json::from_str::<serde_json::Value>(s).unwrap_or_else(|_| json!({}))
                }
                Some(other) if other.is_object() => other.clone(),
                _ => json!({}),
            };
            tool_calls.push(AgentToolCallDto {
                id,
                name: name.to_string(),
                arguments,
                error: None,
            });
        }
    }

    let content = if let Some(s) = msg["content"].as_str() {
        s.trim().to_string()
    } else if let Some(arr) = msg["content"].as_array() {
        arr.iter()
            .filter_map(|item| item.get("text").and_then(|v| v.as_str()))
            .collect::<Vec<_>>()
            .join("")
            .trim()
            .to_string()
    } else if !tool_calls.is_empty() {
        String::new()
    } else {
        return Err(AppError::new(
            "Unexpected response format from OpenAI-compatible API",
        ));
    };

    let reasoning = msg
        .get("reasoning_content")
        .or_else(|| msg.get("reasoning"))
        .or_else(|| msg.get("thinking"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    Ok(AiCallResult {
        provider_label: target.label.clone(),
        content,
        reasoning,
        tool_calls,
    })
}

async fn call_target_messages(
    target: &ResolvedAiTarget,
    system: &str,
    messages: &[AgentChatMessage],
    native_tools: bool,
) -> Result<AiCallResult, AppError> {
    match target.provider.as_str() {
        "claude-api" => call_claude_messages(target, system, messages, native_tools).await,
        "ollama" => call_ollama_messages(target, system, messages).await,
        _ => call_openai_messages(target, system, messages, native_tools).await,
    }
}

fn effective_system_prompt(settings: &Settings, default_system: &str) -> String {
    match settings
        .ai
        .system_prompt_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(custom) => format!("{default_system}\n\nAdditional instructions:\n{custom}"),
        None => default_system.to_string(),
    }
}

fn strip_markdown_fences(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_open = if let Some(after_ticks) = trimmed.strip_prefix("```") {
        if let Some(nl_pos) = after_ticks.find('\n') {
            let first_line = &after_ticks[..nl_pos];
            if first_line.chars().all(|c| {
                c.is_ascii_alphanumeric() || c == '_' || c == '-' || c.is_ascii_whitespace()
            }) {
                &after_ticks[nl_pos + 1..]
            } else {
                after_ticks
            }
        } else {
            let token_end = after_ticks
                .find(|c: char| !c.is_ascii_alphabetic())
                .unwrap_or(after_ticks.len());
            let lang = &after_ticks[..token_end];
            if matches!(
                lang.to_ascii_lowercase().as_str(),
                "sql" | "postgresql" | "postgres" | "pgsql" | "mysql" | "json" | "jsonc"
            ) {
                &after_ticks[token_end..]
            } else {
                after_ticks
            }
        }
    } else {
        trimmed
    };
    without_open
        .trim_end()
        .strip_suffix("```")
        .unwrap_or(without_open)
        .trim()
        .to_string()
}

/// Dispatch to the configured backend or default model profile.
async fn call_ai_detailed(
    settings: &Settings,
    system: &str,
    user_prompt: &str,
) -> Result<AiCallResult, AppError> {
    let effective_system = effective_system_prompt(settings, system);
    let target = resolve_ai_target(settings, None);
    let messages = [AgentChatMessage {
        role: "user".to_string(),
        content: user_prompt.to_string(),
        ..Default::default()
    }];
    call_target_messages(&target, &effective_system, &messages, false).await
}

async fn call_ai(settings: &Settings, system: &str, user_prompt: &str) -> Result<String, AppError> {
    let res = call_ai_detailed(settings, system, user_prompt).await?;
    let (_, without_think) = split_think_blocks(&res.content);
    Ok(without_think)
}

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

/// Extracts any `<think>...</think>` blocks from a model response and returns
/// `(Option<thinking_text>, remaining_text)`.
fn split_think_blocks(raw: &str) -> (Option<String>, String) {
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
fn extract_layout_json_value(raw: &str) -> Option<serde_json::Value> {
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

fn build_er_layout_prompts(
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

fn parse_tool_call_json(raw_inner: &str, next_idx: usize) -> Option<AgentToolCallDto> {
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
fn extract_tool_calls(raw: &str) -> (Vec<AgentToolCallDto>, String) {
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
fn build_agent_system_prompt(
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
             - `open_er_diagram`: `{\"database\": \"<optional db/schema>\"}` — open the interactive ER Diagram tab in the workspace.\n\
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

async fn cancel_agent_request<T>(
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
async fn agent_chat_impl(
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

fn push_unique_model(list: &mut Vec<String>, model: &str) {
    let trimmed = model.trim();
    if !trimmed.is_empty() && !list.iter().any(|m| m == trimmed) {
        list.push(trimmed.to_string());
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
mod tests {
    use super::*;

    #[tokio::test]
    async fn agent_stop_drops_active_request_and_cleans_registration() {
        struct DropNotify(Option<tokio::sync::oneshot::Sender<()>>);
        impl Drop for DropNotify {
            fn drop(&mut self) {
                if let Some(sender) = self.0.take() {
                    sender.send(()).unwrap();
                }
            }
        }
        let registry = crate::query_cancellation::QueryCancellations::default();
        let (guard, cancel, _) = registry.register("model-1").unwrap();
        let (started, ready) = tokio::sync::oneshot::channel();
        let (dropped, observed) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            let _guard = guard;
            cancel_agent_request(cancel, async move {
                let _notify = DropNotify(Some(dropped));
                started.send(()).unwrap();
                std::future::pending::<Result<(), AppError>>().await
            })
            .await
        });
        ready.await.unwrap();
        assert!(registry.cancel("model-1"));
        assert!(task.await.unwrap().is_err());
        observed.await.unwrap();
        assert!(!registry.cancel("model-1"));
    }

    #[tokio::test]
    async fn agent_stop_closes_inflight_http_request() {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (received, ready) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0; 4096];
            assert!(socket.read(&mut buffer).await.unwrap() > 0);
            received.send(()).unwrap();
            tokio::time::timeout(Duration::from_secs(5), socket.read(&mut buffer))
                .await
                .unwrap()
                .unwrap()
        });
        let registry = crate::query_cancellation::QueryCancellations::default();
        let (guard, cancel, _) = registry.register("http-request").unwrap();
        let request = tokio::spawn(async move {
            let _guard = guard;
            cancel_agent_request(cancel, async move {
                reqwest::Client::new()
                    .get(format!("http://{address}/"))
                    .send()
                    .await
                    .map_err(|error| AppError::new(error.to_string()))?;
                Ok(())
            })
            .await
        });
        ready.await.unwrap();
        assert!(registry.cancel("http-request"));
        assert!(request.await.unwrap().is_err());
        assert_eq!(server.await.unwrap(), 0);
        assert!(!registry.cancel("http-request"));
    }

    #[tokio::test]
    async fn agent_stop_before_poll_wins_over_ready_response() {
        let registry = crate::query_cancellation::QueryCancellations::default();
        let (_guard, cancel, _) = registry.register("model-2").unwrap();
        assert!(registry.cancel("model-2"));
        assert!(
            cancel_agent_request(cancel, async { Ok::<_, AppError>(42) })
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn agent_response_and_errors_propagate_without_stop() {
        let registry = crate::query_cancellation::QueryCancellations::default();
        let (_guard, cancel, _) = registry.register("model-3").unwrap();
        assert_eq!(
            cancel_agent_request(cancel, async { Ok::<_, AppError>(42) })
                .await
                .unwrap(),
            42
        );
        let (_guard2, cancel2, _) = registry.register("model-4").unwrap();
        let error = cancel_agent_request(cancel2, async {
            Err::<(), _>(AppError::new("provider failed"))
        })
        .await
        .unwrap_err();
        assert!(error.to_string().contains("provider failed"));
    }

    #[test]
    fn ai_client_is_built_once_and_shared() {
        let first = ai_client().expect("client");
        let second = ai_client().expect("client");
        assert!(std::ptr::eq(first, second));
    }

    #[test]
    fn strip_markdown_fences_handles_all_dialects() {
        assert_eq!(
            strip_markdown_fences("```postgresql\nSELECT * FROM \"users\";\n```"),
            "SELECT * FROM \"users\";"
        );
        assert_eq!(strip_markdown_fences("```sql\nSELECT 1;\n```"), "SELECT 1;");
        assert_eq!(
            strip_markdown_fences("```json\n[{\"column\": \"id\"}]\n```"),
            "[{\"column\": \"id\"}]"
        );
        assert_eq!(strip_markdown_fences("SELECT 1;"), "SELECT 1;");
    }

    #[test]
    fn split_think_and_extract_layout_json_handles_braces_in_think() {
        let raw = "<think>First let's check {users, roles} and {orders} in the schema.</think>\n\
                   Here is the organized layout:\n\
                   ```json\n\
                   {\n\
                     \"thinking\": [\"Users is the root table\"],\n\
                     \"recommended_layout_mode\": \"radial\",\n\
                     \"recommended_view_mode\": \"keys\",\n\
                     \"recommended_edge_style\": \"bezier\",\n\
                     \"domains\": [\n\
                       {\"name\": \"Identity\", \"color\": \"#3b82f6\", \"tables\": [\"users\", \"roles\"]}\n\
                     ]\n\
                   }\n\
                   ```";
        let (think, without_think) = split_think_blocks(raw);
        assert_eq!(
            think.as_deref(),
            Some("First let's check {users, roles} and {orders} in the schema.")
        );
        let val = extract_layout_json_value(&without_think).expect("valid layout json");
        assert_eq!(val["domains"][0]["name"], "Identity");
        assert_eq!(val["recommended_layout_mode"], "radial");
        assert_eq!(val["recommended_view_mode"], "keys");
        assert_eq!(val["recommended_edge_style"], "bezier");
    }

    #[test]
    fn build_er_layout_prompts_handles_default_and_custom_prompts_in_both_languages() {
        let schema = r#"[{"name":"users"},{"name":"orders"}]"#;

        let (sys_en, user_en) = build_er_layout_prompts("en", schema, None);
        assert!(sys_en.contains("concise English"));
        assert!(sys_en.contains("\"recommended_layout_mode\""));
        assert!(!sys_en.contains("CRITICAL USER INSTRUCTION"));
        assert!(!user_en.contains("User custom layout instruction"));
        assert!(user_en.contains(schema));

        let (sys_empty, user_empty) = build_er_layout_prompts("en", schema, Some("   "));
        assert!(!sys_empty.contains("CRITICAL USER INSTRUCTION"));
        assert!(!user_empty.contains("User custom layout instruction"));

        let custom = "  Group into 3 microservices: Auth, Billing, Inventory and use radial mode  ";
        let (sys_vi, user_vi) = build_er_layout_prompts("vi", schema, Some(custom));
        assert!(sys_vi.contains("Tiếng Việt"));
        assert!(sys_vi.contains("6. CRITICAL USER INSTRUCTION"));
        assert!(user_vi
            .contains("Group into 3 microservices: Auth, Billing, Inventory and use radial mode"));
        assert!(user_vi.contains("User custom layout instruction:"));
        assert!(user_vi.contains(schema));
    }

    #[test]
    fn effective_system_prompt_respects_override() {
        let mut settings = Settings::default();
        assert_eq!(effective_system_prompt(&settings, "Base"), "Base");
        settings.ai.system_prompt_override = Some("Use lowercase keywords.".to_string());
        assert_eq!(
            effective_system_prompt(&settings, "Base"),
            "Base\n\nAdditional instructions:\nUse lowercase keywords."
        );
    }

    #[test]
    fn resolve_ai_target_prioritizes_override_then_default_then_legacy() {
        let mut settings = Settings::default();
        settings.ai.openai_api_key = "sk-legacy-openai".to_string();
        settings.ai.models = vec![
            AiModelProfile {
                id: "deepseek-v3".to_string(),
                name: "DeepSeek V3".to_string(),
                provider: "openai".to_string(),
                model: "deepseek-chat".to_string(),
                api_key: "sk-deepseek-123".to_string(),
                base_url: "https://api.deepseek.com/v1".to_string(),
                enabled: true,
                temperature: Some(0.3),
                max_tokens: Some(4096),
                reasoning_effort: None,
                system_prompt_override: None,
                native_tools: None,
            },
            AiModelProfile {
                id: "claude-sonnet".to_string(),
                name: "Claude Sonnet 4.5".to_string(),
                provider: "claude-api".to_string(),
                model: "claude-sonnet-4-5".to_string(),
                api_key: "sk-ant-456".to_string(),
                base_url: "https://api.anthropic.com".to_string(),
                enabled: true,
                temperature: None,
                max_tokens: Some(8192),
                reasoning_effort: None,
                system_prompt_override: Some("Be concise".to_string()),
                native_tools: None,
            },
        ];
        settings.ai.default_model_id = Some("deepseek-v3".to_string());

        // 1. Default model resolution
        let def_target = resolve_ai_target(&settings, None);
        assert_eq!(def_target.profile_id, "deepseek-v3");
        assert_eq!(def_target.model, "deepseek-chat");
        assert_eq!(def_target.api_key, "sk-deepseek-123");
        assert_eq!(def_target.temperature, Some(0.3));
        assert_eq!(def_target.max_tokens, Some(4096));

        // 2. Explicit model_id override resolution
        let override_target = resolve_ai_target(&settings, Some("claude-sonnet"));
        assert_eq!(override_target.profile_id, "claude-sonnet");
        assert_eq!(override_target.provider, "claude-api");
        assert_eq!(override_target.api_key, "sk-ant-456");
        assert_eq!(
            override_target.system_prompt_override.as_deref(),
            Some("Be concise")
        );

        // 3. Debug redacts api_key
        let dbg = format!("{override_target:?}");
        assert!(dbg.contains("<redacted>"));
        assert!(!dbg.contains("sk-ant-456"));
    }

    #[test]
    fn testing_synthesized_legacy_profiles_uses_resolved_provider_key() {
        let mut settings = Settings::default();
        settings.ai.openai_api_key = "resolved-openai".into();
        settings.ai.claude_api_key = "resolved-claude".into();
        for (id, provider, expected) in [
            ("legacy-openai", "openai", "resolved-openai"),
            ("legacy-claude", "claude-api", "resolved-claude"),
        ] {
            let profile: AiModelProfile = serde_json::from_value(json!({
                "id": id, "name": "Legacy", "provider": provider,
                "model": "example", "api_key": "KEYCHAIN_STORED"
            }))
            .expect("legacy profile");
            assert_eq!(
                target_for_profile_test(&settings, profile).api_key,
                expected
            );
        }
    }

    #[test]
    fn profile_test_respects_explicit_and_profile_keys_and_openai_endpoint_scope() {
        let mut settings = Settings::default();
        settings.ai.openai_api_key = "legacy-key".into();
        let profile: AiModelProfile = serde_json::from_value(json!({
            "id": "custom", "name": "Custom", "provider": "openai",
            "model": "example", "base_url": "https://custom.example/v1",
            "api_key": "KEYCHAIN_STORED"
        }))
        .expect("custom profile");
        assert!(target_for_profile_test(&settings, profile.clone())
            .api_key
            .is_empty());
        let mut persisted = profile.clone();
        persisted.api_key = "profile-key".into();
        settings.ai.models.push(persisted);
        assert_eq!(
            target_for_profile_test(&settings, profile.clone()).api_key,
            "profile-key"
        );
        let mut explicit = profile;
        explicit.api_key = "new-key".into();
        assert_eq!(
            target_for_profile_test(&settings, explicit).api_key,
            "new-key"
        );
    }

    #[test]
    fn extract_tool_calls_parses_xml_and_fenced_blocks() {
        let raw = "Let me inspect the `users` table first.\n\n\
                   <tool_call>\n\
                   {\"name\": \"describe_table\", \"arguments\": {\"table\": \"users\"}}\n\
                   </tool_call>\n\n\
                   And open a console tab:\n\
                   ```tool_call\n\
                   {\"tool\": \"open_sql_console\", \"args\": {\"sql\": \"SELECT * FROM users LIMIT 10;\", \"auto_run\": true}}\n\
                   ```";
        let (calls, cleaned) = extract_tool_calls(raw);
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].id, "call_1");
        assert_eq!(calls[0].name, "describe_table");
        assert_eq!(calls[0].arguments["table"], "users");

        assert_eq!(calls[1].id, "call_2");
        assert_eq!(calls[1].name, "open_sql_console");
        assert_eq!(calls[1].arguments["auto_run"], true);

        assert!(!cleaned.contains("<tool_call>"));
        assert!(!cleaned.contains("```tool_call"));
        assert!(cleaned.contains("Let me inspect the `users` table first."));
    }

    #[test]
    fn build_agent_system_prompt_includes_schema_rules_and_tools_in_agent_modes() {
        let ask_prompt = build_agent_system_prompt(
            Some("postgres"),
            Some("- users (id uuid [PK], email text)"),
            Some("SQL Tab: SELECT * FROM users;"),
            Some("Always answer in Vietnamese"),
            Some("ask"),
            Some("- Rule: Always use explicit column lists"),
            Some("Prefer CTEs over subqueries"),
            false,
        );
        assert!(ask_prompt.contains("PostgreSQL"));
        assert!(ask_prompt.contains("- users (id uuid [PK], email text)"));
        assert!(ask_prompt.contains("SQL Tab: SELECT * FROM users;"));
        assert!(ask_prompt.contains("Always answer in Vietnamese"));
        assert!(ask_prompt.contains("Active Rules, Memories & Skills:"));
        assert!(ask_prompt.contains("Prefer CTEs over subqueries"));
        assert!(!ask_prompt.contains("EasyDatabase Interactive Agent Tool Protocol"));

        let auto_prompt = build_agent_system_prompt(
            Some("postgres"),
            None,
            None,
            None,
            Some("auto-safe"),
            None,
            None,
            false,
        );
        assert!(auto_prompt.contains("EasyDatabase Interactive Agent Tool Protocol"));
        assert!(auto_prompt.contains("run_read_query"));
        assert!(auto_prompt.contains("open_table_tab"));
    }

    #[test]
    fn native_tool_mode_drops_the_xml_protocol_from_the_prompt() {
        let native = build_agent_system_prompt(
            Some("postgres"),
            None,
            None,
            None,
            Some("auto-safe"),
            None,
            None,
            true,
        );
        assert!(native.contains("EasyDatabase Interactive Agent Tools:"));
        assert!(!native.contains("<tool_call>"));
    }
}
