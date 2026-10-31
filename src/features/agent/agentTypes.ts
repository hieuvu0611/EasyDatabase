import type { DbType } from "../../shared/types";

export type AgentMode = "ask" | "supervised" | "auto-safe" | "full-auto";

export type AgentToolName =
  | "list_tables"
  | "describe_table"
  | "run_read_query"
  | "explain_query"
  | "execute_write_query"
  | "propose_row_changes"
  | "apply_row_changes"
  | "open_table_tab"
  | "open_sql_console"
  | "open_er_diagram"
  | "open_compare_sync"
  | "save_sql_snippet"
  | "save_memory"
  | "use_skill";

/** Immutable snapshot of where an action was proposed; execution never falls back to the current selection. */
export interface AgentActionTarget {
  connId: string;
  dbType: DbType;
  database: string | null;
  schema: string | null;
  environment: "development" | "staging" | "production";
  connName: string;
}

export interface AgentActionReceipt {
  objectId: string;
  operationId: string;
  /** `unconfirmed` = the action was issued but the UI did not acknowledge it in time. */
  status: "applied" | "completed" | "error" | "unconfirmed";
}

export interface AgentToolCall {
  id: string;
  name: AgentToolName | string;
  arguments: Record<string, unknown>;
  /** Null when the proposal had no connection; absent on threads saved before targets existed. */
  target?: AgentActionTarget | null;
  /** Integrity check over name + arguments + target, verified before execution. */
  digest?: string;
  /** What the model was told about the outcome (already redacted); replayed in later turns. */
  feedback?: string;
  /** Proof (or lack of it) that a workspace action reached the UI. */
  receipt?: AgentActionReceipt;
  status: "pending_approval" | "running" | "completed" | "rejected" | "error";
  resultSummary?: string;
  queryResult?: {
    columns: string[];
    rows: unknown[][];
    rowCount: number;
    durationMs: number;
  };
  error?: string;
}

export interface AgentToolCallWire {
  id?: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Set by the backend when the call failed registry validation. */
  error?: string;
}

/** One transcript entry as the backend expects it; tool calls/results keep their call IDs. */
export interface AgentWireMessage {
  role: "user" | "assistant";
  content: string;
  tool_calls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  tool_results?: Array<{ id: string; content: string }>;
}

export interface AiModelTestResult {
  ok: boolean;
  latency_ms: number;
  model: string;
  provider_label?: string;
  reply_preview?: string;
  message: string;
}

export interface AgentChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string | null;
  providerLabel?: string;
  modelId?: string;
  timestamp: number;
  toolCalls?: AgentToolCall[];
  attachedRuleIds?: string[];
}

export type AgentRunStatus =
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "budget_exhausted";

/** Everything needed to resume a run without reading panel state. */
export interface AgentRunContext {
  schemaContext: string | null;
  activeContext: string | null;
  modelId: string | null;
  agentSystemPrompt: string | null;
  rulesContext: string | null;
  dbType: string | null;
  mode: AgentMode;
  target: AgentActionTarget | null;
  /** Snapshots the user shared for this run; a write is refused if their object changed since. */
  sharedContext: Array<{ title: string; objectId: string; version: number }>;
}

export interface AgentRunState {
  status: AgentRunStatus;
  /** Model calls made since the last user message or approval round. */
  stepsUsed: number;
  context: AgentRunContext;
  error?: string | null;
  stopRequested?: boolean;
  /** How the last model call carried tools; "text" is the limited fallback mode. */
  toolMode?: "native" | "text";
}

export interface AgentThread {
  id: string;
  title: string;
  messages: AgentChatMessage[];
  createdAt: number;
  updatedAt: number;
  run?: AgentRunState;
}

export interface AgentChatRequest {
  messages: AgentWireMessage[];
  schemaContext?: string | null;
  activeContext?: string | null;
  modelId?: string | null;
  agentSystemPrompt?: string | null;
  dbType?: string | null;
  agentMode?: string | null;
  rulesContext?: string | null;
}

export interface AgentChatResponse {
  content: string;
  reasoning?: string | null;
  provider_label: string;
  model_id: string;
  tool_calls?: AgentToolCallWire[];
  /** "native" = provider tool-calling API; "text" = limited `<tool_call>` fallback. */
  tool_mode?: "native" | "text";
}
