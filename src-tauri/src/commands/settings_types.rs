use serde::{Deserialize, Serialize};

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

pub(super) fn default_editor_keymap() -> String {
    "default".into()
}
pub(super) fn default_editor_tab_size() -> u8 {
    4
}
pub(super) fn default_editor_format_on_save() -> bool {
    false
}
pub(super) fn default_editor_word_wrap() -> bool {
    true
}
pub(super) fn default_editor_auto_close_brackets() -> bool {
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

pub(super) fn default_query_limit() -> u32 {
    500
}
pub(super) fn default_danger_warning_no_where() -> bool {
    true
}
pub(super) fn default_max_rows_in_memory() -> u32 {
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
    pub region: String,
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
    pub id: String,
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
    pub id: String,
    pub name: String,
    #[serde(default = "default_backend")]
    pub provider: String, // "openai" | "claude-api" | "ollama"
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

pub(super) fn default_send_row_samples() -> bool {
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
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,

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
    #[serde(default)]
    pub(crate) mcp_access: Option<crate::mcp::access::AccessSettings>,
    #[serde(default)]
    pub mcp_access_migration_notice: bool,
}

pub(super) fn default_backend() -> String {
    "openai".into()
}
pub(super) fn default_openai_base_url() -> String {
    "https://api.openai.com/v1".into()
}
pub(super) fn default_openai_model() -> String {
    "gpt-4o".into()
}
pub(super) fn default_ollama_model() -> String {
    "llama3.1".into()
}
pub(super) fn default_ollama_url() -> String {
    "http://localhost:11434".into()
}
pub(super) fn default_mcp_port() -> u16 {
    3456
}
pub(super) fn default_mcp_read_only() -> bool {
    true
}
pub(super) fn default_mcp_filter_mode() -> String {
    "all".into()
}
pub(super) fn default_system_font_size() -> f32 {
    12.0
}
pub(super) fn default_table_font_size() -> f32 {
    12.0
}
pub(super) fn default_editor_font_size() -> f32 {
    14.0
}
pub(super) fn default_desc_font_size() -> f32 {
    11.0
}
pub(super) fn default_ui_zoom() -> f32 {
    100.0
}
pub(super) fn default_system_font_family() -> String {
    "".into()
}
pub(super) fn default_editor_font_family() -> String {
    "".into()
}
pub(super) fn default_language() -> String {
    "en".into()
}
pub(super) fn default_use_keyring() -> bool {
    true
}

pub(super) fn default_true() -> bool {
    true
}
pub(super) fn default_false() -> bool {
    false
}
pub(super) fn default_rule_kind() -> String {
    "rule".into()
}
pub(super) fn default_rule_scope() -> String {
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
            auto_check_updates: true,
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
            mcp_access: Some(crate::mcp::access::AccessSettings::new_install()),
            mcp_access_migration_notice: false,
        }
    }
}
