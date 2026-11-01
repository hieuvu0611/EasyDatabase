use super::*;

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
pub(crate) struct ClaudeResponse {
    content: Vec<ClaudeContent>,
}

#[derive(Deserialize)]
pub(crate) struct ClaudeContent {
    #[serde(rename = "type")]
    content_type: String,
    text: Option<String>,
    thinking: Option<String>,
    id: Option<String>,
    name: Option<String>,
    input: Option<serde_json::Value>,
}

#[derive(Deserialize)]
pub(crate) struct OllamaResponse {
    message: OllamaMessage,
}

#[derive(Deserialize)]
pub(crate) struct OllamaMessage {
    content: String,
}

pub(crate) struct AiCallResult {
    pub(crate) provider_label: String,
    pub(crate) content: String,
    pub(crate) reasoning: Option<String>,
    pub(crate) tool_calls: Vec<AgentToolCallDto>,
}

// ── Shared HTTP client with timeout ──────────────────────────────────────────

pub(crate) const CLOUD_AI_TIMEOUT: Duration = Duration::from_secs(120);
pub(crate) const OLLAMA_CHAT_TIMEOUT: Duration = Duration::from_secs(120); // local models are slower
pub(crate) const OLLAMA_CHECK_TIMEOUT: Duration = Duration::from_secs(3);
pub(crate) const MAX_AGENT_MESSAGES: usize = 30;

static AI_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

/// Process-wide HTTP client (connection pool + TLS config reused across calls).
/// Timeouts are set per request with `RequestBuilder::timeout`.
pub(crate) fn ai_client() -> Result<&'static reqwest::Client, AppError> {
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
pub(crate) fn target_from_profile(
    settings: &Settings,
    profile: &AiModelProfile,
) -> ResolvedAiTarget {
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
pub(crate) fn is_reasoning_model(model_name: &str) -> bool {
    let lower = model_name.trim().to_ascii_lowercase();
    lower.starts_with("o1")
        || lower.starts_with("o3")
        || lower.starts_with("o4")
        || lower.contains("reasoner")
}

// ── Core AI call helpers ──────────────────────────────────────────────────────

pub(crate) async fn call_claude_messages(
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

pub(crate) async fn call_ollama_messages(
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
pub(crate) async fn call_openai_messages(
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

pub(crate) async fn call_target_messages(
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

pub(crate) fn effective_system_prompt(settings: &Settings, default_system: &str) -> String {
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

pub(crate) fn strip_markdown_fences(raw: &str) -> String {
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
pub(crate) async fn call_ai_detailed(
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

pub(crate) async fn call_ai(
    settings: &Settings,
    system: &str,
    user_prompt: &str,
) -> Result<String, AppError> {
    let res = call_ai_detailed(settings, system, user_prompt).await?;
    let (_, without_think) = split_think_blocks(&res.content);
    Ok(without_think)
}
