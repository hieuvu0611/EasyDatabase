use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

use crate::error::AppError;

fn settings_path() -> Result<PathBuf, AppError> {
    let dir = if let Ok(custom_dir) = std::env::var("EASYDATABASE_TEST_SETTINGS_DIR") {
        PathBuf::from(custom_dir)
    } else {
        dirs::config_dir()
            .ok_or_else(|| AppError::new("Cannot determine config directory"))?
            .join("easydatabase")
    };
    fs::create_dir_all(&dir).map_err(|e| AppError::new(e.to_string()))?;
    Ok(dir.join("settings.json"))
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct EditorConfig {
    #[serde(default = "default_editor_keymap")]
    pub keymap: String, // "default" | "vim" | "emacs" | "sublime"
    #[serde(default = "default_editor_tab_size")]
    pub tab_size: u8,
    #[serde(default = "default_editor_format_on_save")]
    pub format_on_save: bool,
    #[serde(default = "default_editor_word_wrap")]
    pub word_wrap: bool,
    #[serde(default = "default_editor_auto_close_brackets")]
    pub auto_close_brackets: bool,
}

fn default_editor_keymap() -> String {
    "default".into()
}
fn default_editor_tab_size() -> u8 {
    4
}
fn default_editor_format_on_save() -> bool {
    false
}
fn default_editor_word_wrap() -> bool {
    true
}
fn default_editor_auto_close_brackets() -> bool {
    true
}

impl Default for EditorConfig {
    fn default() -> Self {
        Self {
            keymap: default_editor_keymap(),
            tab_size: default_editor_tab_size(),
            format_on_save: default_editor_format_on_save(),
            word_wrap: default_editor_word_wrap(),
            auto_close_brackets: default_editor_auto_close_brackets(),
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct QueryConfig {
    #[serde(default = "default_query_limit")]
    pub default_limit: u32,
    #[serde(default = "default_danger_warning_no_where")]
    pub danger_warning_no_where: bool,
    #[serde(default = "default_max_rows_in_memory")]
    pub max_rows_in_memory: u32,
}

fn default_query_limit() -> u32 {
    500
}
fn default_danger_warning_no_where() -> bool {
    true
}
fn default_max_rows_in_memory() -> u32 {
    5000
}

impl Default for QueryConfig {
    fn default() -> Self {
        Self {
            default_limit: default_query_limit(),
            danger_warning_no_where: default_danger_warning_no_where(),
            max_rows_in_memory: default_max_rows_in_memory(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SecurityConfig {
    #[serde(default = "default_use_keyring")]
    pub use_keyring: bool,
    pub master_password_hash: Option<String>,
    pub master_password_salt: Option<String>,
}

impl std::fmt::Debug for SecurityConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecurityConfig")
            .field("use_keyring", &self.use_keyring)
            .field("master_password_hash", &"<redacted>")
            .field("master_password_salt", &"<redacted>")
            .finish()
    }
}

impl Default for SecurityConfig {
    fn default() -> Self {
        Self {
            use_keyring: default_use_keyring(),
            master_password_hash: None,
            master_password_salt: None,
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct BackupConfig {
    /// Folder new checkpoint backups are saved to by default; `None` = ask each time.
    #[serde(default)]
    pub default_dir: Option<String>,
    /// Remote destination offered next to "Local"; `None` = S3 option disabled.
    #[serde(default)]
    pub s3: Option<S3Config>,
}

/// Where S3 credentials come from.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum S3AuthMode {
    /// The machine's AWS login: env vars, `~/.aws` profile, SSO, credential_process, IMDS.
    #[default]
    Default,
    /// Access key ID from settings + secret from the OS keychain (`s3_secret_access_key`).
    Static,
}

/// Non-secret S3 settings; a static secret key lives only in the OS keychain.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct S3Config {
    /// Empty = AWS; otherwise an S3-compatible endpoint (MinIO, R2, ...).
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub auth_mode: S3AuthMode,
    /// `~/.aws` profile for `Default` mode; empty = `AWS_PROFILE` or "default".
    #[serde(default)]
    pub profile: String,
    /// Only used in `Static` mode.
    #[serde(default)]
    pub access_key_id: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct AgentKnowledgeItem {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_rule_kind")]
    pub kind: String, // "rule" | "memory" | "skill"
    #[serde(default = "default_rule_scope")]
    pub scope: String, // "always" | "auto" | "manual" | "db-engine" | "connection"
    #[serde(default)]
    pub db_engines: Vec<String>,
    #[serde(default)]
    pub connection_ids: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub updated_at: i64,
    /// `"user"` (written or confirmed by the user) or `"inferred"` (saved by the agent).
    #[serde(default)]
    pub provenance: Option<String>,
    /// Where an inferred memory came from (conversation / connection).
    #[serde(default)]
    pub evidence: Option<String>,
    /// When the agent last verified the fact (ms since epoch).
    #[serde(default)]
    pub verified_at: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct AiModelProfile {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_backend")]
    pub provider: String, // "openai" | "claude-api" | "ollama"
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub system_prompt_override: Option<String>,
    /// `Some(true)` forces native tool calling for this profile (OpenAI-compatible servers that
    /// support it); `None` = automatic (official OpenAI / Anthropic endpoints only).
    #[serde(default)]
    pub native_tools: Option<bool>,
}

impl std::fmt::Debug for AiModelProfile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AiModelProfile")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("provider", &self.provider)
            .field("model", &self.model)
            .field("api_key", &"<redacted>")
            .field("base_url", &self.base_url)
            .field("enabled", &self.enabled)
            .field("temperature", &self.temperature)
            .field("max_tokens", &self.max_tokens)
            .field("reasoning_effort", &self.reasoning_effort)
            .field("system_prompt_override", &self.system_prompt_override)
            .finish()
    }
}

fn default_send_row_samples() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AiConfig {
    #[serde(default = "default_backend")]
    pub backend: String,
    #[serde(default)]
    pub claude_api_key: String,
    #[serde(default)]
    pub openai_api_key: String,
    #[serde(default = "default_openai_base_url")]
    pub openai_base_url: String,
    #[serde(default = "default_openai_model")]
    pub openai_model: String,
    #[serde(default = "default_ollama_model")]
    pub ollama_model: String,
    #[serde(default = "default_ollama_url")]
    pub ollama_url: String,
    pub system_prompt_override: Option<String>,
    #[serde(default)]
    pub context_blacklist_tables: Vec<String>,
    /// Whether query result rows may be included in follow-up requests to the AI provider.
    #[serde(default = "default_send_row_samples")]
    pub send_row_samples: bool,
    #[serde(default)]
    pub models: Vec<AiModelProfile>,
    #[serde(default)]
    pub default_model_id: Option<String>,
    #[serde(default)]
    pub agent_model_id: Option<String>,
    #[serde(default)]
    pub agent_system_prompt: Option<String>,
    #[serde(default)]
    pub rules: Vec<AgentKnowledgeItem>,
}

impl std::fmt::Debug for AiConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AiConfig")
            .field("backend", &self.backend)
            .field("claude_api_key", &"<redacted>")
            .field("openai_api_key", &"<redacted>")
            .field("openai_base_url", &self.openai_base_url)
            .field("openai_model", &self.openai_model)
            .field("ollama_model", &self.ollama_model)
            .field("ollama_url", &self.ollama_url)
            .field("system_prompt_override", &self.system_prompt_override)
            .field("context_blacklist_tables", &self.context_blacklist_tables)
            .field("send_row_samples", &self.send_row_samples)
            .field("models", &self.models)
            .field("default_model_id", &self.default_model_id)
            .field("agent_model_id", &self.agent_model_id)
            .field("agent_system_prompt", &self.agent_system_prompt)
            .field("rules", &self.rules)
            .finish()
    }
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            backend: default_backend(),
            claude_api_key: String::new(),
            openai_api_key: String::new(),
            openai_base_url: default_openai_base_url(),
            openai_model: default_openai_model(),
            ollama_model: default_ollama_model(),
            ollama_url: default_ollama_url(),
            system_prompt_override: None,
            context_blacklist_tables: Vec::new(),
            send_row_samples: default_send_row_samples(),
            models: Vec::new(),
            default_model_id: None,
            agent_model_id: None,
            agent_system_prompt: None,
            rules: Vec::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Settings {
    // ── UI / Basic ────────────────────────────────────────────
    #[serde(default = "default_system_font_size")]
    pub system_font_size: f32,
    #[serde(default = "default_table_font_size")]
    pub table_font_size: f32,
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: f32,
    #[serde(default = "default_desc_font_size")]
    pub desc_font_size: f32,
    #[serde(default = "default_ui_zoom")]
    pub ui_zoom: f32,
    #[serde(default = "default_system_font_family")]
    pub system_font_family: String,
    #[serde(default = "default_editor_font_family")]
    pub editor_font_family: String,
    #[serde(default = "default_language")]
    pub language: String,

    // ── Sub-Configurations ────────────────────────────────────
    #[serde(default)]
    pub editor: EditorConfig,
    #[serde(default)]
    pub query: QueryConfig,
    #[serde(default)]
    pub security: SecurityConfig,
    #[serde(default)]
    pub ai: AiConfig,
    #[serde(default)]
    pub backup: BackupConfig,

    // ── MCP (Keep for compatibility) ──────────────────────────
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    #[serde(default = "default_mcp_read_only")]
    pub mcp_read_only: bool,
    #[serde(default = "default_mcp_filter_mode")]
    pub mcp_filter_mode: String,
    #[serde(default)]
    pub mcp_allowed_connections: Vec<String>,
    #[serde(default)]
    pub mcp_allowed_groups: Vec<String>,
    #[serde(default)]
    pub custom_groups: Vec<String>,
    #[serde(default = "default_true")]
    pub mcp_allow_query: bool,
    #[serde(default = "default_true")]
    pub mcp_allow_schema: bool,
    #[serde(default = "default_true")]
    pub mcp_allow_mutation: bool,
    #[serde(default = "default_false")]
    pub mcp_allow_raw_execute: bool,
    #[serde(default = "default_true")]
    pub mcp_allow_connection_management: bool,
}

fn default_backend() -> String {
    "openai".into()
}
fn default_openai_base_url() -> String {
    "https://api.openai.com/v1".into()
}
fn default_openai_model() -> String {
    "gpt-4o".into()
}
fn default_ollama_model() -> String {
    "llama3.1".into()
}
fn default_ollama_url() -> String {
    "http://localhost:11434".into()
}
fn default_mcp_port() -> u16 {
    3456
}
fn default_mcp_read_only() -> bool {
    true
}
fn default_mcp_filter_mode() -> String {
    "all".into()
}
fn default_system_font_size() -> f32 {
    12.0
}
fn default_table_font_size() -> f32 {
    12.0
}
fn default_editor_font_size() -> f32 {
    14.0
}
fn default_desc_font_size() -> f32 {
    11.0
}
fn default_ui_zoom() -> f32 {
    100.0
}
fn default_system_font_family() -> String {
    "".into()
}
fn default_editor_font_family() -> String {
    "".into()
}
fn default_language() -> String {
    "en".into()
}
fn default_use_keyring() -> bool {
    false
}

fn default_true() -> bool {
    true
}
fn default_false() -> bool {
    false
}
fn default_rule_kind() -> String {
    "rule".into()
}
fn default_rule_scope() -> String {
    "always".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            system_font_size: default_system_font_size(),
            table_font_size: default_table_font_size(),
            editor_font_size: default_editor_font_size(),
            desc_font_size: default_desc_font_size(),
            ui_zoom: default_ui_zoom(),
            system_font_family: default_system_font_family(),
            editor_font_family: default_editor_font_family(),
            language: default_language(),
            editor: EditorConfig::default(),
            query: QueryConfig::default(),
            security: SecurityConfig::default(),
            ai: AiConfig::default(),
            backup: BackupConfig::default(),
            mcp_port: default_mcp_port(),
            mcp_read_only: default_mcp_read_only(),
            mcp_filter_mode: default_mcp_filter_mode(),
            mcp_allowed_connections: Vec::new(),
            mcp_allowed_groups: Vec::new(),
            custom_groups: Vec::new(),
            mcp_allow_query: true,
            mcp_allow_schema: true,
            mcp_allow_mutation: true,
            mcp_allow_raw_execute: false,
            mcp_allow_connection_management: true,
        }
    }
}

fn hex_decode(s: &str) -> Option<String> {
    if s.len() % 2 != 0 {
        return None;
    }
    let mut bytes = Vec::new();
    for i in (0..s.len()).step_by(2) {
        let hex = &s[i..i + 2];
        let byte = u8::from_str_radix(hex, 16).ok()?;
        bytes.push(byte);
    }
    String::from_utf8(bytes).ok()
}

fn hex_encode(s: &str) -> String {
    s.as_bytes().iter().map(|b| format!("{:02x}", b)).collect()
}

fn delete_keyring_secret(account: &str) {
    if let Ok(entry) = keyring::Entry::new("easydatabase", account) {
        // Ignore error when credential is not present in OS keychain
        let _ = entry.delete_credential();
    }
}

fn resolve_stored_secret(secret: &mut String, account: &str) {
    if let Some(hex) = secret.strip_prefix("HEX:") {
        if let Some(decoded) = hex_decode(hex) {
            *secret = decoded;
        }
    }
    if *secret == "KEYCHAIN_STORED" {
        if let Ok(entry) = keyring::Entry::new("easydatabase", account) {
            if let Ok(pwd) = entry.get_password() {
                *secret = pwd;
            } else {
                secret.clear();
            }
        } else {
            secret.clear();
        }
    }
}

fn persist_secret_with_keyring(secret: &mut String, existing_secret: &str, account: &str) {
    if !secret.is_empty() && *secret != "KEYCHAIN_STORED" {
        let mut saved_in_keyring = false;
        if let Ok(entry) = keyring::Entry::new("easydatabase", account) {
            if entry.set_password(secret).is_ok() {
                saved_in_keyring = true;
            }
        }
        if saved_in_keyring {
            *secret = "KEYCHAIN_STORED".to_string();
        } else {
            *secret = format!("HEX:{}", hex_encode(secret));
        }
    } else if secret.is_empty() {
        delete_keyring_secret(account);
    } else if *secret == "KEYCHAIN_STORED" {
        let in_keyring = keyring::Entry::new("easydatabase", account)
            .ok()
            .and_then(|e| e.get_password().ok())
            .is_some();
        if !in_keyring && !existing_secret.is_empty() && existing_secret != "KEYCHAIN_STORED" {
            *secret = format!("HEX:{}", hex_encode(existing_secret));
        }
    }
}

fn synthesize_legacy_models(ai: &mut AiConfig) {
    if !ai.models.is_empty() {
        return;
    }

    let mut synthesized = Vec::new();

    if !ai.openai_api_key.trim().is_empty() {
        let model = if ai.openai_model.trim().is_empty() {
            default_openai_model()
        } else {
            ai.openai_model.trim().to_string()
        };
        let base_url = if ai.openai_base_url.trim().is_empty() {
            default_openai_base_url()
        } else {
            ai.openai_base_url.trim().to_string()
        };
        synthesized.push(AiModelProfile {
            id: "legacy-openai".to_string(),
            name: format!("OpenAI ({model})"),
            provider: "openai".to_string(),
            model,
            api_key: ai.openai_api_key.clone(),
            base_url,
            enabled: true,
            temperature: None,
            max_tokens: None,
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        });
    }

    if !ai.claude_api_key.trim().is_empty() {
        synthesized.push(AiModelProfile {
            id: "legacy-claude".to_string(),
            name: "Claude Sonnet 4.5".to_string(),
            provider: "claude-api".to_string(),
            model: "claude-sonnet-4-5".to_string(),
            api_key: ai.claude_api_key.clone(),
            base_url: "https://api.anthropic.com".to_string(),
            enabled: true,
            temperature: None,
            max_tokens: None,
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        });
    }

    if ai.backend == "ollama" {
        let model = if ai.ollama_model.trim().is_empty() {
            default_ollama_model()
        } else {
            ai.ollama_model.trim().to_string()
        };
        let base_url = if ai.ollama_url.trim().is_empty() {
            default_ollama_url()
        } else {
            ai.ollama_url.trim().to_string()
        };
        synthesized.push(AiModelProfile {
            id: "legacy-ollama".to_string(),
            name: format!("Ollama ({model})"),
            provider: "ollama".to_string(),
            model,
            api_key: String::new(),
            base_url,
            enabled: true,
            temperature: None,
            max_tokens: None,
            reasoning_effort: None,
            system_prompt_override: None,
            native_tools: None,
        });
    }

    if !synthesized.is_empty() {
        if ai.default_model_id.is_none() {
            let matching_id = synthesized
                .iter()
                .find(|m| m.provider == ai.backend)
                .or_else(|| synthesized.first())
                .map(|m| m.id.clone());
            ai.default_model_id.clone_from(&matching_id);
            if ai.agent_model_id.is_none() {
                ai.agent_model_id = matching_id;
            }
        }
        ai.models = synthesized;
    }
}

fn parse_settings_value(parsed: &serde_json::Value) -> Settings {
    if let Ok(s) = serde_json::from_value::<Settings>(parsed.clone()) {
        return s;
    }

    let Ok(mut merged) = serde_json::to_value(Settings::default()) else {
        return Settings::default();
    };
    let Some(src_obj) = parsed.as_object() else {
        return Settings::default();
    };

    for (key, val) in src_obj {
        let prev_top = merged.get(key).cloned();
        if let Some(obj) = merged.as_object_mut() {
            obj.insert(key.clone(), val.clone());
        }
        if serde_json::from_value::<Settings>(merged.clone()).is_ok() {
            continue;
        }
        // Revert the failing top-level value and try field-by-field if it is a nested object
        if let Some(obj) = merged.as_object_mut() {
            if let Some(prev) = prev_top.clone() {
                obj.insert(key.clone(), prev);
            } else {
                obj.remove(key);
            }
        }
        if let Some(sub_src) = val.as_object() {
            for (sub_key, sub_val) in sub_src {
                let prev_sub = merged.get(key).and_then(|v| v.get(sub_key)).cloned();
                if let Some(target_sub) = merged.get_mut(key).and_then(|v| v.as_object_mut()) {
                    target_sub.insert(sub_key.clone(), sub_val.clone());
                }
                if serde_json::from_value::<Settings>(merged.clone()).is_err() {
                    if let Some(target_sub) = merged.get_mut(key).and_then(|v| v.as_object_mut()) {
                        if let Some(prev) = prev_sub {
                            target_sub.insert(sub_key.clone(), prev);
                        } else {
                            target_sub.remove(sub_key);
                        }
                    }
                }
            }
        }
    }

    serde_json::from_value::<Settings>(merged).unwrap_or_default()
}

pub async fn load_settings_internal() -> Result<Settings, AppError> {
    let path = settings_path()?;
    let mut settings = if !path.exists() {
        Settings::default()
    } else {
        let raw = fs::read_to_string(&path).map_err(|e| AppError::new(e.to_string()))?;
        let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
        let mut s: Settings = parse_settings_value(&parsed);

        // Migrate old flat config keys to nested structures
        if s.ai.claude_api_key.is_empty() {
            if let Some(val) = parsed.get("claude_api_key").and_then(|v| v.as_str()) {
                s.ai.claude_api_key = val.to_string();
            }
        }
        if s.ai.backend == "openai" && parsed.get("ai_backend").is_some() {
            if let Some(val) = parsed.get("ai_backend").and_then(|v| v.as_str()) {
                s.ai.backend = val.to_string();
            }
        }
        if s.ai.openai_api_key.is_empty() {
            if let Some(val) = parsed.get("openai_api_key").and_then(|v| v.as_str()) {
                s.ai.openai_api_key = val.to_string();
            }
        }
        if s.ai.openai_base_url == default_openai_base_url() {
            if let Some(val) = parsed.get("openai_base_url").and_then(|v| v.as_str()) {
                s.ai.openai_base_url = val.to_string();
            }
        }
        if s.ai.openai_model == default_openai_model() {
            if let Some(val) = parsed.get("openai_model").and_then(|v| v.as_str()) {
                s.ai.openai_model = val.to_string();
            }
        }
        if s.ai.ollama_model == default_ollama_model() {
            if let Some(val) = parsed.get("ollama_model").and_then(|v| v.as_str()) {
                s.ai.ollama_model = val.to_string();
            }
        }
        if s.ai.ollama_url == default_ollama_url() {
            if let Some(val) = parsed.get("ollama_url").and_then(|v| v.as_str()) {
                s.ai.ollama_url = val.to_string();
            }
        }
        if !s.security.use_keyring && parsed.get("use_keyring").is_some() {
            if let Some(val) = parsed.get("use_keyring").and_then(|v| v.as_bool()) {
                s.security.use_keyring = val;
            }
        }

        s
    };

    resolve_stored_secret(&mut settings.ai.claude_api_key, "claude_api_key");
    resolve_stored_secret(&mut settings.ai.openai_api_key, "openai_api_key");

    for profile in &mut settings.ai.models {
        let account = format!("ai_model_key_{}", profile.id);
        resolve_stored_secret(&mut profile.api_key, &account);
    }

    if settings.ai.models.is_empty() {
        synthesize_legacy_models(&mut settings.ai);
    }

    Ok(settings)
}

#[tauri::command]
pub async fn load_settings() -> Result<Settings, AppError> {
    let mut settings = load_settings_internal().await?;
    if settings.security.use_keyring {
        if !settings.ai.claude_api_key.is_empty() {
            settings.ai.claude_api_key = "KEYCHAIN_STORED".to_string();
        }
        if !settings.ai.openai_api_key.is_empty() {
            settings.ai.openai_api_key = "KEYCHAIN_STORED".to_string();
        }
        for profile in &mut settings.ai.models {
            if !profile.api_key.is_empty() {
                profile.api_key = "KEYCHAIN_STORED".to_string();
            }
        }
    }
    Ok(settings)
}

#[tauri::command]
pub async fn save_settings(mut settings: Settings) -> Result<Settings, AppError> {
    let path = settings_path()?;
    let existing = load_settings_internal().await.unwrap_or_default();

    // Sync legacy fields from default_model_id profile if legacy fields are empty
    if let Some(ref def_id) = settings.ai.default_model_id {
        if let Some(def_profile) = settings.ai.models.iter().find(|m| &m.id == def_id) {
            let resolved_def_key = if def_profile.api_key == "KEYCHAIN_STORED" {
                existing
                    .ai
                    .models
                    .iter()
                    .find(|m| m.id == def_profile.id)
                    .map(|m| m.api_key.as_str())
                    .unwrap_or("")
                    .to_string()
            } else {
                def_profile.api_key.clone()
            };
            settings.ai.backend = def_profile.provider.clone();
            match def_profile.provider.as_str() {
                "openai" => {
                    if settings.ai.openai_api_key.is_empty() && !resolved_def_key.is_empty() {
                        settings.ai.openai_api_key = resolved_def_key;
                    }
                    if !def_profile.base_url.trim().is_empty() {
                        settings.ai.openai_base_url = def_profile.base_url.clone();
                    }
                    if !def_profile.model.trim().is_empty() {
                        settings.ai.openai_model = def_profile.model.clone();
                    }
                }
                "claude-api" => {
                    if settings.ai.claude_api_key.is_empty() && !resolved_def_key.is_empty() {
                        settings.ai.claude_api_key = resolved_def_key;
                    }
                }
                "ollama" => {
                    if !def_profile.base_url.trim().is_empty() {
                        settings.ai.ollama_url = def_profile.base_url.clone();
                    }
                    if !def_profile.model.trim().is_empty() {
                        settings.ai.ollama_model = def_profile.model.clone();
                    }
                }
                _ => {}
            }
        }
    }

    // Clean up OS keychain entries for any model profiles removed since last save
    for old_profile in &existing.ai.models {
        if !settings.ai.models.iter().any(|m| m.id == old_profile.id) {
            let account = format!("ai_model_key_{}", old_profile.id);
            delete_keyring_secret(&account);
        }
    }

    if settings.security.use_keyring {
        persist_secret_with_keyring(
            &mut settings.ai.claude_api_key,
            &existing.ai.claude_api_key,
            "claude_api_key",
        );
        persist_secret_with_keyring(
            &mut settings.ai.openai_api_key,
            &existing.ai.openai_api_key,
            "openai_api_key",
        );

        for profile in &mut settings.ai.models {
            let account = format!("ai_model_key_{}", profile.id);
            let existing_key = existing
                .ai
                .models
                .iter()
                .find(|m| m.id == profile.id)
                .map(|m| m.api_key.as_str())
                .unwrap_or("");
            persist_secret_with_keyring(&mut profile.api_key, existing_key, &account);
        }
    } else {
        // If use_keyring is false:
        // 1. If previously we used keyring, clean it up
        if existing.ai.claude_api_key == "KEYCHAIN_STORED" || existing.security.use_keyring {
            delete_keyring_secret("claude_api_key");
            delete_keyring_secret("openai_api_key");
            for old_profile in &existing.ai.models {
                let account = format!("ai_model_key_{}", old_profile.id);
                delete_keyring_secret(&account);
            }
        }

        // 2. Resolve "KEYCHAIN_STORED" placeholder if they sent it, to keep the keys in plaintext in settings.json
        if settings.ai.claude_api_key == "KEYCHAIN_STORED" {
            settings.ai.claude_api_key = existing.ai.claude_api_key;
        }
        if settings.ai.openai_api_key == "KEYCHAIN_STORED" {
            settings.ai.openai_api_key = existing.ai.openai_api_key;
        }
        for profile in &mut settings.ai.models {
            if profile.api_key == "KEYCHAIN_STORED" {
                if let Some(old_profile) = existing.ai.models.iter().find(|m| m.id == profile.id) {
                    profile.api_key = old_profile.api_key.clone();
                } else {
                    profile.api_key.clear();
                }
            }
        }
    }

    let json = serde_json::to_string_pretty(&settings).map_err(|e| AppError::new(e.to_string()))?;
    let tmp_path = path.with_extension("json.tmp");
    if fs::write(&tmp_path, &json).is_ok() {
        if fs::rename(&tmp_path, &path).is_err() {
            let _ = fs::remove_file(&tmp_path);
            fs::write(&path, &json).map_err(|e| AppError::new(e.to_string()))?;
        }
    } else {
        fs::write(&path, &json).map_err(|e| AppError::new(e.to_string()))?;
    }

    // Mask passwords for frontend response only if use_keyring is true
    if settings.security.use_keyring {
        if !settings.ai.claude_api_key.is_empty() {
            settings.ai.claude_api_key = "KEYCHAIN_STORED".to_string();
        }
        if !settings.ai.openai_api_key.is_empty() {
            settings.ai.openai_api_key = "KEYCHAIN_STORED".to_string();
        }
        for profile in &mut settings.ai.models {
            if !profile.api_key.is_empty() {
                profile.api_key = "KEYCHAIN_STORED".to_string();
            }
        }
    }
    Ok(settings)
}

/// Write text content to a path chosen by the user via the native save dialog.
#[tauri::command]
pub async fn save_to_file(path: String, content: String) -> Result<(), AppError> {
    fs::write(&path, content).map_err(|e| AppError::new(e.to_string()))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn test_settings_serialization() {
        let default_settings = Settings::default();
        assert_eq!(default_settings.language, "en");
        assert_eq!(default_settings.editor.tab_size, 4);

        let json = serde_json::to_string(&default_settings).unwrap();
        let deserialized: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(deserialized.language, "en");
        assert_eq!(deserialized.editor.tab_size, 4);

        let custom_json = r#"{"language": "vi", "editor": {"tab_size": 2}, "mcp_port": 5000}"#;
        let deserialized_custom: Settings = serde_json::from_str(custom_json).unwrap();
        assert_eq!(deserialized_custom.language, "vi");
        assert_eq!(deserialized_custom.editor.tab_size, 2);
        assert_eq!(deserialized_custom.mcp_port, 5000);
        assert_eq!(deserialized_custom.ai.backend, "openai"); // should fallback to default
    }

    #[test]
    fn old_backup_config_without_s3_still_parses() {
        let s: Settings = serde_json::from_str(r#"{"backup": {"default_dir": "/b"}}"#).unwrap();
        assert_eq!(s.backup.default_dir.as_deref(), Some("/b"));
        assert!(s.backup.s3.is_none());
    }

    #[test]
    fn s3_config_defaults_to_machine_credentials() {
        let s: Settings = serde_json::from_str(
            r#"{"backup": {"s3": {"region": "ap-southeast-1", "bucket": "b"}}}"#,
        )
        .unwrap();
        let s3 = s.backup.s3.unwrap();
        assert_eq!(s3.auth_mode, S3AuthMode::Default);
        assert_eq!((s3.profile.as_str(), s3.access_key_id.as_str()), ("", ""));
    }

    #[test]
    fn ai_model_profile_redacts_api_key_in_debug() {
        let profile = AiModelProfile {
            id: "openai-gpt-4o".to_string(),
            name: "GPT-4o".to_string(),
            provider: "openai".to_string(),
            model: "gpt-4o".to_string(),
            api_key: "sk-super-secret-12345".to_string(),
            base_url: "https://api.openai.com/v1".to_string(),
            enabled: true,
            temperature: Some(0.2),
            max_tokens: Some(4096),
            reasoning_effort: Some("high".to_string()),
            system_prompt_override: Some("Use snake_case".to_string()),
            native_tools: None,
        };
        let dbg = format!("{profile:?}");
        assert!(dbg.contains("<redacted>"));
        assert!(!dbg.contains("sk-super-secret-12345"));
        assert!(dbg.contains("4096"));
    }

    #[test]
    fn ai_model_profile_and_agent_knowledge_item_serialization() {
        let raw_json = r#"{
            "ai": {
                "models": [
                    {
                        "id": "o3-profile",
                        "name": "OpenAI o3",
                        "provider": "openai",
                        "model": "o3",
                        "temperature": 0.1,
                        "max_tokens": 8192,
                        "reasoning_effort": "high",
                        "system_prompt_override": "Think deeply."
                    }
                ],
                "rules": [
                    {
                        "id": "rule-1",
                        "name": "Snake Case Rule",
                        "content": "Always use snake_case."
                    }
                ]
            }
        }"#;
        let parsed: Settings = serde_json::from_str(raw_json).unwrap();
        assert_eq!(parsed.ai.models.len(), 1);
        let m = &parsed.ai.models[0];
        assert_eq!(m.id, "o3-profile");
        assert_eq!(m.temperature, Some(0.1));
        assert_eq!(m.max_tokens, Some(8192));
        assert_eq!(m.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(m.system_prompt_override.as_deref(), Some("Think deeply."));

        assert_eq!(parsed.ai.rules.len(), 1);
        let r = &parsed.ai.rules[0];
        assert_eq!(r.id, "rule-1");
        assert_eq!(r.kind, "rule");
        assert_eq!(r.scope, "always");
        assert!(r.enabled);
        assert_eq!(r.content, "Always use snake_case.");
    }

    #[test]
    fn synthesize_legacy_models_migrates_existing_keys() {
        let mut ai = AiConfig {
            backend: "claude-api".to_string(),
            claude_api_key: "sk-ant-legacy".to_string(),
            openai_api_key: "sk-openai-legacy".to_string(),
            openai_model: "deepseek-chat".to_string(),
            openai_base_url: "https://api.deepseek.com/v1".to_string(),
            ..AiConfig::default()
        };
        synthesize_legacy_models(&mut ai);
        assert_eq!(ai.models.len(), 2);
        assert_eq!(ai.default_model_id.as_deref(), Some("legacy-claude"));
        assert_eq!(ai.agent_model_id.as_deref(), Some("legacy-claude"));
    }

    #[test]
    fn partial_invalid_section_preserves_other_settings() {
        let raw = r#"{
            "language": "vi",
            "ui_zoom": 130.0,
            "mcp_port": 4567,
            "editor": { "tab_size": "invalid_not_a_u8", "word_wrap": false },
            "backup": { "default_dir": "/tmp/backups", "s3": { "endpoint": "http://localhost:9000" } }
        }"#;
        let parsed: serde_json::Value = serde_json::from_str(raw).unwrap();
        let s = parse_settings_value(&parsed);
        assert_eq!(s.language, "vi");
        assert_eq!(s.ui_zoom, 130.0);
        assert_eq!(s.mcp_port, 4567);
        assert!(!s.editor.word_wrap);
        assert_eq!(s.editor.tab_size, 4);
        assert_eq!(s.backup.default_dir.as_deref(), Some("/tmp/backups"));
    }

    #[tokio::test]
    async fn save_and_load_settings_round_trip() {
        let dir = std::env::temp_dir().join("easydatabase_test_settings_roundtrip");
        let _ = fs::remove_dir_all(&dir);
        std::env::set_var("EASYDATABASE_TEST_SETTINGS_DIR", &dir);

        let mut custom = Settings::default();
        custom.language = "vi".to_string();
        custom.editor_font_size = 18.0;
        custom.editor.format_on_save = true;
        custom.custom_groups = vec!["Production".to_string()];

        save_settings(custom).await.expect("save should succeed");
        let loaded = load_settings().await.expect("load should succeed");

        assert_eq!(loaded.language, "vi");
        assert_eq!(loaded.editor_font_size, 18.0);
        assert!(loaded.editor.format_on_save);
        assert_eq!(loaded.custom_groups, vec!["Production".to_string()]);

        std::env::remove_var("EASYDATABASE_TEST_SETTINGS_DIR");
        let _ = fs::remove_dir_all(&dir);
    }
}
