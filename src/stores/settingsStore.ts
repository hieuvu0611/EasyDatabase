import { create } from "zustand";

export interface EditorConfig {
  keymap: string; // "default" | "vim" | "emacs" | "sublime"
  tab_size: number;
  format_on_save: boolean;
  word_wrap: boolean;
  auto_close_brackets: boolean;
}

export interface QueryConfig {
  default_limit: number;
  danger_warning_no_where: boolean;
  max_rows_in_memory: number;
}

export interface SecurityConfig {
  use_keyring: boolean;
  master_password_hash?: string;
  master_password_salt?: string;
}

export interface AgentKnowledgeItem {
  id: string;
  name: string;
  description?: string;
  kind: "rule" | "memory" | "skill";
  scope: "always" | "auto" | "manual" | "db-engine" | "connection";
  db_engines: string[];
  connection_ids: string[];
  enabled: boolean;
  content: string;
  updated_at: number;
  /** "inferred" = saved by the agent and not yet confirmed by the user. */
  provenance?: "user" | "inferred";
  evidence?: string;
  verified_at?: number;
}

export interface AiModelProfile {
  id: string;
  name: string;
  provider: "openai" | "claude-api" | "ollama";
  model: string;
  api_key: string;
  base_url: string;
  enabled: boolean;
  temperature?: number | null;
  max_tokens?: number | null;
  reasoning_effort?: "low" | "medium" | "high" | null;
  system_prompt_override?: string | null;
  /** true = always send tool definitions through the provider API; unset = automatic (official endpoints only). */
  native_tools?: boolean | null;
}

export interface AiConfig {
  backend: "openai" | "claude-api" | "ollama";
  claude_api_key: string;
  openai_api_key: string;
  openai_base_url: string;
  openai_model: string;
  ollama_model: string;
  ollama_url: string;
  system_prompt_override?: string;
  context_blacklist_tables: string[];
  /** When false, query results are never sent back to the AI provider (columns and row counts only). */
  send_row_samples: boolean;
  models?: AiModelProfile[];
  default_model_id?: string | null;
  agent_model_id?: string | null;
  agent_system_prompt?: string;
  rules?: AgentKnowledgeItem[];
}

/** "default" = the machine's AWS login (env, ~/.aws profile, SSO); "static" = key ID + keychain secret. */
export type S3AuthMode = "default" | "static";

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  auth_mode: S3AuthMode;
  /** ~/.aws profile for "default" mode; "" = AWS_PROFILE or "default". */
  profile: string;
  /** Only used in "static" mode. */
  access_key_id: string;
}

export interface BackupConfig {
  /** Folder new checkpoint backups are saved to; null = ask each time. */
  default_dir: string | null;
  /** null = S3 destination not configured. */
  s3: S3Config | null;
}

export type McpAccessMode = "disabled" | "manual" | "auto";
export type McpCapability =
  | "list_connections" | "connect" | "create_connection" | "disconnect"
  | "read_schema" | "read_data" | "insert_data" | "update_data" | "delete_data"
  | "batch_edit" | "raw_write" | "switch_database" | "create_checkpoint"
  | "list_checkpoints" | "list_saved_queries";
export type McpPermissions = Partial<Record<McpCapability, McpAccessMode>>;
export interface McpAccessSettings {
  version: 1;
  global: McpPermissions;
  groups: Record<string, McpPermissions>;
  connections: Record<string, McpPermissions>;
}

export interface Settings {
  system_font_size: number;
  table_font_size?: number;
  editor_font_size: number;
  desc_font_size: number;
  ui_zoom?: number;
  system_font_family: string;
  editor_font_family: string;
  language: "en" | "vi";
  auto_check_updates: boolean;

  editor: EditorConfig;
  query: QueryConfig;
  security: SecurityConfig;
  ai: AiConfig;
  backup: BackupConfig;

  // MCP server
  mcp_port: number;
  mcp_read_only: boolean;
  mcp_filter_mode: "all" | "whitelist";
  mcp_allowed_connections: string[];
  mcp_allowed_groups: string[];
  custom_groups: string[];
  mcp_allow_query: boolean;
  mcp_allow_schema: boolean;
  mcp_allow_mutation: boolean;
  mcp_allow_raw_execute: boolean;
  mcp_allow_connection_management: boolean;
  mcp_access: McpAccessSettings;
  mcp_access_migration_notice: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  system_font_size: 12,
  table_font_size: 12,
  editor_font_size: 14,
  desc_font_size: 11,
  ui_zoom: 100,
  system_font_family: "",
  editor_font_family: "",
  language: "en",
  auto_check_updates: true,
  editor: {
    keymap: "default",
    tab_size: 4,
    format_on_save: false,
    word_wrap: true,
    auto_close_brackets: true,
  },
  query: {
    default_limit: 500,
    danger_warning_no_where: true,
    max_rows_in_memory: 5000,
  },
  security: {
    use_keyring: true,
  },
  ai: {
    backend: "openai",
    claude_api_key: "",
    openai_api_key: "",
    openai_base_url: "https://api.openai.com/v1",
    openai_model: "gpt-4o",
    ollama_model: "llama3.1",
    ollama_url: "http://localhost:11434",
    context_blacklist_tables: [],
    send_row_samples: true,
    models: [],
    default_model_id: null,
    agent_model_id: null,
    agent_system_prompt: "",
    rules: [],
  },
  backup: {
    default_dir: null,
    s3: null,
  },
  mcp_port: 3456,
  mcp_read_only: true,
  mcp_filter_mode: "all",
  mcp_allowed_connections: [],
  mcp_allowed_groups: [],
  custom_groups: [],
  mcp_allow_query: true,
  mcp_allow_schema: true,
  mcp_allow_mutation: true,
  mcp_allow_raw_execute: false,
  mcp_allow_connection_management: true,
  mcp_access: {
    version: 1,
    global: { list_connections: "auto", read_schema: "auto", read_data: "auto", list_checkpoints: "auto", list_saved_queries: "auto" },
    groups: {},
    connections: {},
  },
  mcp_access_migration_notice: false,
};

/** Well-known OpenAI-compatible provider presets */
export const OPENAI_PRESETS = [
  { label: "OpenAI",     base_url: "https://api.openai.com/v1",                                 model: "gpt-4.1" },
  { label: "Gemini",     base_url: "https://generativelanguage.googleapis.com/v1beta/openai",   model: "gemini-2.5-pro" },
  { label: "DeepSeek",   base_url: "https://api.deepseek.com/v1",                               model: "deepseek-chat" },
  { label: "xAI Grok",   base_url: "https://api.x.ai/v1",                                       model: "grok-3" },
  { label: "Groq",       base_url: "https://api.groq.com/openai/v1",                            model: "llama-3.3-70b-versatile" },
  { label: "OpenRouter", base_url: "https://openrouter.ai/api/v1",                              model: "anthropic/claude-sonnet-4.5" },
  { label: "LM Studio",  base_url: "http://localhost:1234/v1",                                  model: "local-model" },
] as const;

/** Popular Cursor-style multi-model presets for one-click profile creation */
export const CURSOR_MODEL_PRESETS: ReadonlyArray<{
  idPrefix: string;
  name: string;
  provider: AiModelProfile["provider"];
  model: string;
  base_url: string;
}> = [
  {
    idPrefix: "openai-gpt-4-1",
    name: "GPT-4.1 (OpenAI)",
    provider: "openai",
    model: "gpt-4.1",
    base_url: "https://api.openai.com/v1",
  },
  {
    idPrefix: "openai-gpt-4o",
    name: "GPT-4o (OpenAI)",
    provider: "openai",
    model: "gpt-4o",
    base_url: "https://api.openai.com/v1",
  },
  {
    idPrefix: "openai-o3",
    name: "o3 (OpenAI)",
    provider: "openai",
    model: "o3",
    base_url: "https://api.openai.com/v1",
  },
  {
    idPrefix: "openai-o4-mini",
    name: "o4-mini (OpenAI)",
    provider: "openai",
    model: "o4-mini",
    base_url: "https://api.openai.com/v1",
  },
  {
    idPrefix: "claude-opus-4-6",
    name: "Claude Opus 4.6",
    provider: "claude-api",
    model: "claude-opus-4-6",
    base_url: "https://api.anthropic.com",
  },
  {
    idPrefix: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    provider: "claude-api",
    model: "claude-sonnet-4-6",
    base_url: "https://api.anthropic.com",
  },
  {
    idPrefix: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    provider: "claude-api",
    model: "claude-sonnet-4-5",
    base_url: "https://api.anthropic.com",
  },
  {
    idPrefix: "gemini-2-5-pro",
    name: "Gemini 2.5 Pro",
    provider: "openai",
    model: "gemini-2.5-pro",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  {
    idPrefix: "gemini-2-5-flash",
    name: "Gemini 2.5 Flash",
    provider: "openai",
    model: "gemini-2.5-flash",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  {
    idPrefix: "deepseek-v3",
    name: "DeepSeek V3",
    provider: "openai",
    model: "deepseek-chat",
    base_url: "https://api.deepseek.com/v1",
  },
  {
    idPrefix: "deepseek-r1",
    name: "DeepSeek R1",
    provider: "openai",
    model: "deepseek-reasoner",
    base_url: "https://api.deepseek.com/v1",
  },
  {
    idPrefix: "xai-grok-3",
    name: "Grok 3 (xAI)",
    provider: "openai",
    model: "grok-3",
    base_url: "https://api.x.ai/v1",
  },
  {
    idPrefix: "groq-llama-3-3",
    name: "Groq Llama 3.3 70B",
    provider: "openai",
    model: "llama-3.3-70b-versatile",
    base_url: "https://api.groq.com/openai/v1",
  },
  {
    idPrefix: "openrouter-sonnet",
    name: "OpenRouter (Claude 4.5)",
    provider: "openai",
    model: "anthropic/claude-sonnet-4.5",
    base_url: "https://openrouter.ai/api/v1",
  },
  {
    idPrefix: "ollama-qwen-coder",
    name: "Ollama Qwen 2.5 Coder",
    provider: "ollama",
    model: "qwen2.5-coder:32b",
    base_url: "http://localhost:11434",
  },
  {
    idPrefix: "ollama-llama3-1",
    name: "Ollama Llama 3.1",
    provider: "ollama",
    model: "llama3.1",
    base_url: "http://localhost:11434",
  },
];

/** Curated 2025/2026 model suggestions per provider/endpoint */
export const PROVIDER_MODEL_SUGGESTIONS: Record<string, readonly string[]> = {
  openai: [
    "gpt-4.1",
    "gpt-4.1-mini",
    "gpt-4.1-nano",
    "o3",
    "o4-mini",
    "gpt-4o",
    "gpt-4o-mini",
  ],
  "claude-api": [
    "claude-opus-4-6",
    "claude-sonnet-4-6",
    "claude-sonnet-4-5",
    "claude-haiku-4-5",
    "claude-3-7-sonnet-latest",
  ],
  gemini: [
    "gemini-2.5-pro",
    "gemini-2.5-flash",
  ],
  deepseek: [
    "deepseek-chat",
    "deepseek-reasoner",
  ],
  grok: [
    "grok-3",
    "grok-3-mini",
  ],
  groq: [
    "llama-3.3-70b-versatile",
    "qwen-qwq-32b",
  ],
  openrouter: [
    "anthropic/claude-sonnet-4.5",
    "google/gemini-2.5-pro",
    "deepseek/deepseek-r1",
  ],
  ollama: [
    "qwen2.5-coder:32b",
    "deepseek-r1:14b",
    "llama3.3",
    "llama3.1",
  ],
};

export function getSuggestedModelsForProfile(
  profile: Pick<AiModelProfile, "provider" | "base_url">
): string[] {
  if (profile.provider === "claude-api") {
    return [...PROVIDER_MODEL_SUGGESTIONS["claude-api"]];
  }
  if (profile.provider === "ollama") {
    return [...PROVIDER_MODEL_SUGGESTIONS.ollama];
  }
  const url = (profile.base_url || "").toLowerCase();
  if (url.includes("generativelanguage.googleapis.com")) {
    return [...PROVIDER_MODEL_SUGGESTIONS.gemini];
  }
  if (url.includes("deepseek.com")) {
    return [...PROVIDER_MODEL_SUGGESTIONS.deepseek];
  }
  if (url.includes("x.ai")) {
    return [...PROVIDER_MODEL_SUGGESTIONS.grok];
  }
  if (url.includes("groq.com")) {
    return [...PROVIDER_MODEL_SUGGESTIONS.groq];
  }
  if (url.includes("openrouter.ai")) {
    return [...PROVIDER_MODEL_SUGGESTIONS.openrouter];
  }
  return [
    ...PROVIDER_MODEL_SUGGESTIONS.openai,
    ...PROVIDER_MODEL_SUGGESTIONS.gemini,
    ...PROVIDER_MODEL_SUGGESTIONS.deepseek,
    ...PROVIDER_MODEL_SUGGESTIONS.grok,
    ...PROVIDER_MODEL_SUGGESTIONS.groq,
    ...PROVIDER_MODEL_SUGGESTIONS.openrouter,
  ];
}

export const BUILTIN_AGENT_KNOWLEDGE_TEMPLATES: ReadonlyArray<
  Omit<AgentKnowledgeItem, "id" | "updated_at">
> = [
  {
    name: "AGENTS.md: SQL & Schema Guidelines",
    description: "Core SQL formatting, explicit columns, table aliasing, CTEs, and safe LIMIT rules.",
    kind: "rule",
    scope: "always",
    db_engines: [],
    connection_ids: [],
    enabled: true,
    content: `# Database & SQL Engineering Guidelines (AGENTS.md)
- Prefer explicit column lists over \`SELECT *\` in analytical and application queries.
- Always qualify table columns with table aliases when joining multiple tables.
- Use Common Table Expressions (CTEs) for multi-step transformations to keep queries readable.
- Always include a sensible \`LIMIT\` when previewing large transactional or log tables.`,
  },
  {
    name: "Safe Production Query Guardrails",
    description: "Safety rules requiring selective WHERE clauses, pre-count checks, and transactions before mutations.",
    kind: "rule",
    scope: "always",
    db_engines: [],
    connection_ids: [],
    enabled: true,
    content: `# Production Safety Guardrails
- Never propose \`UPDATE\` or \`DELETE\` statements without a selective \`WHERE\` clause on indexed or primary key columns.
- Before running a destructive mutation, write a verification \`SELECT COUNT(*)\` query with the exact same \`WHERE\` filter.
- Prefer wrapping multi-statement data modifications in an explicit transaction (\`BEGIN ... COMMIT\`).`,
  },
  {
    name: "Skill: Query Performance & Index Optimizer",
    description: "Use when optimizing slow SQL queries, analyzing EXPLAIN plans, eliminating full table scans, or designing composite/covering indexes.",
    kind: "skill",
    scope: "auto",
    db_engines: [],
    connection_ids: [],
    enabled: true,
    content: `# Skill: Query Performance & Index Optimizer
When optimizing a slow query or auditing table performance:
1. Inspect table columns, existing indexes, and foreign keys using \`describe_table\`.
2. Identify full table scans, non-SARGable predicates (e.g. functions on indexed columns), and unindexed foreign keys.
3. Recommend composite or covering indexes ordered by equality predicates first, then range/sort columns.
4. Provide the exact \`CREATE INDEX CONCURRENTLY\` (Postgres) or \`CREATE INDEX\` DDL statement and rewritten query.`,
  },
  {
    name: "Skill: Schema Normalization & FK Auditor",
    description: "Use when auditing database schemas for missing primary keys, implicit/unindexed foreign keys, or normalization defects.",
    kind: "skill",
    scope: "auto",
    db_engines: [],
    connection_ids: [],
    enabled: true,
    content: `# Skill: Schema Normalization & FK Auditor
Audit the database schema for structural integrity:
1. Check for tables missing primary keys or using inconsistent ID data types across foreign key relationships.
2. Identify implicit foreign keys (e.g. \`*_id\` columns without a formal FK constraint or index).
3. Highlight nullable columns that should have \`NOT NULL\` or \`DEFAULT\` constraints.
4. Present findings in a Markdown table with Severity, Table, Issue, and Remediation DDL.`,
  },
  {
    name: "Skill: Safe Migration & Rollback Planner",
    description: "Use when planning schema migrations, DDL changes, column renames, or zero-downtime expand-and-contract rollouts.",
    kind: "skill",
    scope: "auto",
    db_engines: [],
    connection_ids: [],
    enabled: true,
    content: `# Skill: Safe Migration & Rollback Planner
For every schema change request, produce a zero-downtime migration plan:
1. **Pre-check SQL**: Verify existing constraints, locks, and nullability.
2. **Forward Migration (Up)**: Use safe expand-and-contract steps (avoid long table rewrites).
3. **Verification Query**: Confirm the schema and data state after migration.
4. **Rollback Script (Down)**: Provide the exact reverse DDL to restore the previous state safely.`,
  },
  {
    name: "Skill: Data Quality & Anomaly Inspector",
    description: "Use when checking tables for orphan records, duplicate business keys, unexpected NULLs, or data anomalies.",
    kind: "skill",
    scope: "auto",
    db_engines: [],
    connection_ids: [],
    enabled: true,
    content: `# Skill: Data Quality & Anomaly Inspector
Inspect target tables for data quality issues:
1. Check for orphan records where foreign key references have no parent row.
2. Detect duplicate business keys (e.g. duplicate emails or external IDs).
3. Spot unexpected \`NULL\` values, empty strings, or out-of-range timestamps/amounts.
4. Run diagnostic read queries and summarize anomalies in a structured GFM table.`,
  },
];

export function isModelProfileReady(profile: AiModelProfile, ai?: AiConfig): boolean {
  if (profile.provider === "ollama") return true;
  if (profile.api_key && profile.api_key.trim().length > 0) return true;
  if (ai) {
    if (profile.provider === "claude-api" && ai.claude_api_key?.trim()) return true;
    if (
      profile.provider === "openai" &&
      ai.openai_api_key?.trim() &&
      (!profile.base_url ||
        profile.base_url === ai.openai_base_url ||
        profile.base_url === "https://api.openai.com/v1")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the configured model profiles or synthesizes fallback profiles from
 * legacy single-provider settings so the UI and Agent Chat always have a valid list.
 */
export function getEffectiveModels(ai: AiConfig): AiModelProfile[] {
  if (ai.models && ai.models.length > 0) {
    return ai.models;
  }

  const list: AiModelProfile[] = [];
  if (ai.openai_api_key?.trim() || ai.backend === "openai") {
    const model = ai.openai_model?.trim() || "gpt-4o";
    list.push({
      id: "legacy-openai",
      name: `OpenAI (${model})`,
      provider: "openai",
      model,
      api_key: ai.openai_api_key || "",
      base_url: ai.openai_base_url || "https://api.openai.com/v1",
      enabled: true,
    });
  }
  if (ai.claude_api_key?.trim() || ai.backend === "claude-api") {
    list.push({
      id: "legacy-claude",
      name: "Claude Sonnet 4.5",
      provider: "claude-api",
      model: "claude-sonnet-4-5",
      api_key: ai.claude_api_key || "",
      base_url: "https://api.anthropic.com",
      enabled: true,
    });
  }
  if (ai.backend === "ollama") {
    const model = ai.ollama_model?.trim() || "llama3.1";
    list.push({
      id: "legacy-ollama",
      name: `Ollama (${model})`,
      provider: "ollama",
      model,
      api_key: "",
      base_url: ai.ollama_url || "http://localhost:11434",
      enabled: true,
    });
  }

  return list;
}

interface SettingsStore {
  settings: Settings;
  loaded: boolean;
  setSettings: (s: Settings) => void;
  setLoaded: () => void;
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  setSettings: (settings) => set({ settings }),
  setLoaded: () => set({ loaded: true }),
}));
