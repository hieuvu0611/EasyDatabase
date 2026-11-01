import {
  describeTable,
  listForeignKeys,
  listIndexes,
  listTables,
  runQuery,
  runReadOnlyQuery,
  explainQuery,
  saveSettings as persistSettings,
} from "../explorer/schemaApi";
import {
  compareObject,
  consoleObject,
  erObject,
  tableObject,
} from "../workspace/workspaceObjects";
import {
  useWorkspaceStore,
  type ObjectViewKind,
} from "../../stores/workspaceStore";
import {
  useSettingsStore,
  type AgentKnowledgeItem,
} from "../../stores/settingsStore";
import type { DbType } from "../../shared/types";
import { saveAgentSqlSnippet } from "./agentApi";
import { computeActionDigest } from "./agentActionTarget";
import { awaitConsoleRunReceipt, awaitFilterApplied, awaitErDiagramReceipt } from "../workspace/receipts";
import { parseErDiagramOptions } from "../er-diagram/erDiagramRequests";
import { applyPreviewedChanges, proposeRowChanges } from "./agentChangeSets";
import { useConnectionStore } from "../connection/connectionStore";
import type {
  AgentActionTarget,
  AgentChatResponse,
  AgentMode,
  AgentToolCall,
  AgentToolCallWire,
} from "./agentTypes";
import { isMutationSql } from "./agentMarkdownParser";
import {
  currentEgressPolicy,
  filterAllowedTables,
  findBlockedReference,
  isTableAllowed,
  redactBlockedReferences,
} from "../../lib/egressPolicy";

/** Throws when text the agent is about to run or store mentions a table hidden from AI. */
function assertNotBlocked(text: string): void {
  const table = findBlockedReference(currentEgressPolicy(), text);
  if (table) {
    throw new Error(
      `Table "${table}" is hidden from the agent by the AI privacy settings.`
    );
  }
}

export interface AgentToolExecutionOutcome {
  status: "completed" | "error";
  resultSummary: string;
  llmFeedback: string;
  queryResult?: AgentToolCall["queryResult"];
  receipt?: AgentToolCall["receipt"];
  error?: string;
}

/**
 * Determines whether a tool call requires explicit user approval under the active AgentMode.
 * Production targets never allow `full-auto` to bypass approval on writes or mutations.
 */
export function doesToolRequireApproval(
  toolName: string,
  mode: AgentMode,
  args?: Record<string, unknown>,
  environment?: AgentActionTarget["environment"] | null
): boolean {
  if (toolName === "use_skill") {
    return false;
  }
  const effectiveMode: AgentMode =
    environment === "production" && mode === "full-auto" ? "auto-safe" : mode;
  if (effectiveMode === "ask" || effectiveMode === "supervised") {
    return true;
  }
  if (effectiveMode === "full-auto") {
    return false;
  }
  // effectiveMode === "auto-safe"
  if (toolName === "execute_write_query" || toolName === "apply_row_changes") {
    return true;
  }
  const sqlCandidate =
    typeof args?.sql === "string"
      ? args.sql
      : typeof args?.query === "string"
        ? args.query
        : "";
  if (toolName === "run_read_query" && sqlCandidate && isMutationSql(sqlCandidate)) {
    return true;
  }
  if (
    toolName === "open_sql_console" &&
    Boolean(args?.auto_run) &&
    sqlCandidate &&
    isMutationSql(sqlCandidate)
  ) {
    return true;
  }
  return false;
}

/**
 * Extracts structured tool calls from `res.tool_calls` or inline `<tool_call>...</tool_call>` / ```` ```tool_call ... ``` ```` blocks.
 */
export function extractToolCallsFromResponse(
  res: AgentChatResponse
): AgentToolCallWire[] {
  if (Array.isArray(res.tool_calls) && res.tool_calls.length > 0) {
    return res.tool_calls;
  }
  const calls: AgentToolCallWire[] = [];
  const regex =
    /(?:<tool_call>\s*([\s\S]*?)\s*<\/tool_call>|```tool_call\s*([\s\S]*?)\s*```)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(res.content || "")) !== null) {
    const rawJson = (match[1] ?? match[2] ?? "").trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson) as {
        id?: string;
        name?: string;
        tool?: string;
        arguments?: Record<string, unknown>;
        args?: Record<string, unknown>;
      };
      const toolName = parsed?.name ?? parsed?.tool;
      const toolArgs = parsed?.arguments ?? parsed?.args;
      if (parsed && typeof toolName === "string") {
        calls.push({
          id: parsed.id,
          name: toolName,
          arguments:
            toolArgs && typeof toolArgs === "object" ? toolArgs : {},
        });
      }
    } catch {
      // ignore malformed block
    }
  }
  return calls;
}

const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set(["execute_write_query", "apply_row_changes"]);
/** Errors after which a write's fate is unknown (it may have been applied before the link broke). */
const LOST_CONNECTION_PATTERN =
  /timed out|timeout|connection (reset|closed|lost|refused|terminated)|broken pipe|unexpected eof|io error|channel closed|pool timed out/i;

/** Plans can be huge; cap what goes back to the model. */
const MAX_PLAN_CHARS = 12_000;

/** How long a workspace action waits for the UI to acknowledge it. */
const CONSOLE_RUN_TIMEOUT_MS = 20_000;
const FILTER_APPLY_TIMEOUT_MS = 3_000;

/** Tools that never touch a database connection; they can run without a target. */
const TARGETLESS_TOOLS = new Set(["save_sql_snippet", "use_skill"]);

function resolveTargetError(call: AgentToolCall): string | null {
  const args = call.arguments ?? {};
  if (TARGETLESS_TOOLS.has(call.name)) return null;
  const target = call.target;
  if (!target) {
    return call.name === "save_memory" ? null : "No active database connection.";
  }
  if (call.digest !== computeActionDigest(call.name, args, target)) {
    return "This proposal changed after it was shown. Ask the agent to propose it again.";
  }
  for (const key of ["conn_id", "database", "schema", "namespace"] as const) {
    const given = args[key];
    const bound =
      key === "conn_id"
        ? target.connId
        : key === "schema"
          ? target.dbType === "postgres"
            ? target.schema
            : target.schema ?? target.database
          : key === "namespace"
            ? target.dbType === "postgres"
              ? target.schema
              : target.database
            : target.database;
    if (bound && typeof given === "string" && given.trim() && given.trim() !== bound) {
      return `Tool arguments point to a different ${key === "conn_id" ? "connection" : "database"} than the one this action was proposed for (${target.connName}).`;
    }
  }
  const stillConnected = useConnectionStore
    .getState()
    .activeConnections.some((c) => c.id === target.connId);
  if (!stillConnected) {
    return `Connection "${target.connName}" is no longer connected. Reconnect and ask the agent again.`;
  }
  return null;
}

function resolveToolNamespace(call: AgentToolCall): string | undefined {
  const target = call.target;
  if (!target) return undefined;
  const args = call.arguments ?? {};
  const nsArg =
    typeof args.namespace === "string" && args.namespace.trim()
      ? args.namespace.trim()
      : undefined;
  if (target.dbType === "postgres") {
    const schemaArg =
      typeof args.schema === "string" && args.schema.trim()
        ? args.schema.trim()
        : undefined;
    return nsArg || schemaArg || target.schema?.trim() || undefined;
  }
  if (target.dbType === "mongodb" || target.dbType === "redis") {
    const dbArg =
      typeof args.database === "string" && args.database.trim()
        ? args.database.trim()
        : undefined;
    return nsArg || dbArg || target.database?.trim() || undefined;
  }
  return nsArg;
}

/**
 * Executes a tool call against the target it was proposed for (`call.target`).
 * The current UI selection and model-supplied ids are never used to pick a connection.
 */
export async function executeAgentToolCall(
  call: AgentToolCall,
  runRead: typeof runReadOnlyQuery = runReadOnlyQuery,
  runWrite: typeof runQuery = runQuery,
): Promise<AgentToolExecutionOutcome> {
  const args = call.arguments ?? {};
  const targetError = resolveTargetError(call);
  if (targetError) {
    return {
      status: "error",
      resultSummary: targetError,
      llmFeedback: `Error executing ${call.name}: ${targetError}`,
      error: targetError,
    };
  }
  const connId = call.target?.connId ?? "";
  const dbType: DbType = call.target?.dbType ?? "postgres";
  const database = call.target?.database ?? undefined;
  const namespace = resolveToolNamespace(call);

  try {
    switch (call.name) {
      case "list_tables": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const tables = filterAllowedTables(
          currentEgressPolicy(),
          await (namespace ? listTables(connId, namespace) : listTables(connId)),
          (t) => t.name
        );
        const names = tables.map((t) => t.name);
        return {
          status: "completed",
          resultSummary: `Found ${names.length} tables`,
          llmFeedback: `Tables (${names.length}): ${names.slice(0, 100).join(", ")}`,
        };
      }

      case "describe_table": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const table = String(args.table ?? args.table_name ?? "").trim();
        if (!table) {
          throw new Error("Missing `table` argument.");
        }
        if (!isTableAllowed(currentEgressPolicy(), table)) {
          throw new Error(
            `Table "${table}" is hidden from the agent by the AI privacy settings.`
          );
        }
        const [columns, indexes, fks] = await Promise.all([
          Promise.resolve(
            namespace ? describeTable(connId, table, namespace) : describeTable(connId, table)
          ).then((r) => r ?? []),
          Promise.resolve(
            namespace ? listIndexes(connId, table, namespace) : listIndexes(connId, table)
          )
            .then((r) => r ?? [])
            .catch(() => []),
          Promise.resolve(
            namespace ? listForeignKeys(connId, table, namespace) : listForeignKeys(connId, table)
          )
            .then((r) => r ?? [])
            .catch(() => []),
        ]);
        const colSummary = columns
          .map(
            (c) =>
              `${c.name} ${c.data_type}${c.is_pk ? " [PK]" : ""}${!c.nullable ? " NOT NULL" : ""}`
          )
          .join(", ");
        const idxSummary = indexes
          .map(
            (ix) =>
              `${ix.name}(${ix.columns})${ix.is_unique ? " UNIQUE" : ""}`
          )
          .join(", ");
        const egress = currentEgressPolicy();
        const fkSummary = fks
          .filter((fk) => isTableAllowed(egress, fk.referenced_table))
          .map(
            (fk) =>
              `${fk.columns} -> ${fk.referenced_table}(${fk.referenced_columns})`
          )
          .join(", ");
        return {
          status: "completed",
          resultSummary: `${table}: ${columns.length} cols, ${indexes.length} indexes, ${fks.length} FKs`,
          llmFeedback: [
            `Table \`${table}\`:`,
            `- Columns: ${colSummary || "none"}`,
            `- Indexes: ${idxSummary || "none"}`,
            `- Foreign Keys: ${fkSummary || "none"}`,
          ].join("\n"),
        };
      }

      case "run_read_query": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const sql = String(args.sql ?? args.query ?? "").trim();
        if (!sql) {
          throw new Error("Missing `sql` argument.");
        }
        if (isMutationSql(sql)) {
          throw new Error(
            "Write or DDL statements are not allowed in `run_read_query`. Use `execute_write_query` instead."
          );
        }
        assertNotBlocked(sql);
        const started = performance.now();
        const res = await (namespace
          ? runRead(connId, sql, namespace)
          : runRead(connId, sql));
        const durationMs = Math.round(performance.now() - started);
        const allRows = res.rows ?? [];
        const uiRows = allRows.slice(0, 50).map((r) => [...r]);
        const llmRows = allRows.slice(0, 25);
        return {
          status: "completed",
          resultSummary: `${allRows.length} rows (${durationMs}ms)`,
          queryResult: {
            columns: res.columns ?? [],
            rows: uiRows,
            rowCount: allRows.length,
            durationMs,
          },
          llmFeedback: JSON.stringify({
            columns: res.columns ?? [],
            rowCount: allRows.length,
            ...(currentEgressPolicy().allowRowSamples
              ? { sampleRows: llmRows }
              : { sampleRowsWithheld: "Row data is not shared with the AI (privacy setting)." }),
          }),
        };
      }

      case "explain_query": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const sql = String(args.sql ?? args.query ?? "").trim();
        if (!sql) {
          throw new Error("Missing `sql` argument.");
        }
        assertNotBlocked(sql);
        const started = performance.now();
        const plan = await (namespace
          ? explainQuery(connId, sql, args.analyze === true, namespace)
          : explainQuery(connId, sql, args.analyze === true));
        const durationMs = Math.round(performance.now() - started);
        const rows = plan.rows ?? [];
        // A plan describes the query, not the data: it is shared regardless of the row-sample setting.
        const text = rows.map((r) => r.map((c) => (typeof c === "string" ? c : JSON.stringify(c))).join(" | ")).join("\n");
        return {
          status: "completed",
          resultSummary: `Plan (${durationMs}ms)`,
          queryResult: {
            columns: plan.columns ?? [],
            rows: rows.slice(0, 50).map((r) => [...r]),
            rowCount: rows.length,
            durationMs,
          },
          llmFeedback: `Execution plan:\n${text.slice(0, MAX_PLAN_CHARS)}`,
        };
      }

      case "execute_write_query": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const sql = String(args.sql ?? args.query ?? "").trim();
        if (!sql) {
          throw new Error("Missing `sql` argument.");
        }
        assertNotBlocked(sql);
        const started = performance.now();
        let res: Awaited<ReturnType<typeof runQuery>>;
        try {
          res = await (namespace ? runWrite(connId, sql, namespace) : runWrite(connId, sql));
        } finally {
          // A failed or interrupted write may still have changed data.
          const ws = useWorkspaceStore.getState();
          ws.openObjects.forEach((obj) => {
            if (obj.connId === connId) ws.bumpDataVersion(obj.id);
          });
        }
        const durationMs = Math.round(performance.now() - started);
        const affected = res.rows_affected ?? res.rows?.length ?? 0;
        return {
          status: "completed",
          resultSummary: `${affected} rows affected (${durationMs}ms)`,
          llmFeedback: `Executed write query successfully. Rows affected: ${affected}.`,
        };
      }

      case "propose_row_changes": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        // `await` so a rejection is caught by this function's try/catch and reported as a tool error.
        return await proposeRowChanges(connId, args, namespace);
      }

      case "apply_row_changes": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        return await applyPreviewedChanges(connId, args);
      }

      case "open_table_tab": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const table = String(args.table ?? args.table_name ?? "").trim();
        if (!table) {
          throw new Error("Missing `table` argument.");
        }
        const viewArg = String(args.view ?? "").trim().toLowerCase();
        const filterArg =
          typeof args.filter === "string" ? args.filter.trim() : "";

        const obj = tableObject({ id: connId, db_type: dbType }, table, namespace ?? database);
        const ws = useWorkspaceStore.getState();
        ws.openObject(obj);

        const validViews: ObjectViewKind[] = [
          "table",
          "tree",
          "text",
          "structure",
          "indexes",
          "ddl",
        ];
        if (validViews.includes(viewArg as ObjectViewKind)) {
          ws.setObjectView(obj.id, viewArg as ObjectViewKind);
        }
        const operationId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        let filterApplied = true;
        if (filterArg) {
          ws.setPendingFilter(obj.id, filterArg);
          filterApplied = await awaitFilterApplied(obj.id, FILTER_APPLY_TIMEOUT_MS);
        }
        const filterNote = !filterArg
          ? ""
          : filterApplied
            ? ` and the filter "${filterArg}" was applied (the resulting row count is not confirmed)`
            : `; the filter "${filterArg}" was NOT confirmed applied within ${FILTER_APPLY_TIMEOUT_MS / 1000}s`;
        return {
          status: "completed",
          resultSummary: `Opened table ${table}${viewArg ? ` (${viewArg})` : ""}${filterArg && !filterApplied ? " (filter unconfirmed)" : ""}`,
          llmFeedback: `Opened table tab \`${table}\` in workspace${viewArg ? ` with view=${viewArg}` : ""}${filterNote}.`,
          receipt: { objectId: obj.id, operationId, status: filterApplied ? "applied" : "unconfirmed" },
        };
      }

      case "open_sql_console": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const sql = String(args.sql ?? args.query ?? "").trim();
        const title =
          typeof args.title === "string" && args.title.trim()
            ? args.title.trim()
            : "Agent Query";
        const wantsAutoRun = Boolean(args.auto_run);
        // Writes never auto-run from here (the read-only path would reject them anyway):
        // the SQL is loaded into the console for the user to run.
        const autoRun = wantsAutoRun && !isMutationSql(sql);

        const obj = consoleObject(
          { id: connId, db_type: dbType },
          title,
          namespace ?? database
        );
        const ws = useWorkspaceStore.getState();
        ws.openObject(obj);

        if (!sql) {
          return {
            status: "completed",
            resultSummary: `Opened SQL Console: ${title}`,
            llmFeedback: `Opened SQL Console tab "${title}".`,
          };
        }
        if (!autoRun) {
          ws.setPendingConsoleSql(obj.id, { sql, title });
          return {
            status: "completed",
            resultSummary: `Opened SQL Console: ${title}`,
            llmFeedback: wantsAutoRun
              ? `Opened SQL Console tab "${title}" and loaded the statement without running it, because it can change data. Use execute_write_query to run it, or ask the user to run it.`
              : `Opened SQL Console tab "${title}" with query.`,
          };
        }

        // The console runs the query itself, so the user sees the same result the agent gets.
        assertNotBlocked(sql);
        const operationId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        ws.setPendingConsoleSql(obj.id, { sql, title, autoRunOperationId: operationId, connId });
        const receipt = await awaitConsoleRunReceipt(operationId, CONSOLE_RUN_TIMEOUT_MS);
        if (!receipt) {
          return {
            status: "completed",
            resultSummary: `Opened Console "${title}" (run not confirmed)`,
            llmFeedback: `Opened SQL Console tab "${title}" and asked it to run the query, but the console did not confirm a result within ${CONSOLE_RUN_TIMEOUT_MS / 1000}s. Do not assume it ran.`,
            receipt: { objectId: obj.id, operationId, status: "unconfirmed" },
          };
        }
        if (receipt.status === "error") {
          const message = redactBlockedReferences(currentEgressPolicy(), receipt.error ?? "Query failed.");
          return {
            status: "error",
            resultSummary: message,
            llmFeedback: `The console ran the query and it failed: ${message}`,
            error: message,
            receipt: { objectId: obj.id, operationId, status: "error" },
          };
        }
        return {
          status: "completed",
          resultSummary: `Ran in Console (${receipt.rowCount} rows, ${receipt.durationMs}ms)`,
          queryResult: {
            columns: receipt.columns,
            rows: receipt.rows.slice(0, 50).map((r) => [...r]),
            rowCount: receipt.rowCount,
            durationMs: receipt.durationMs,
          },
          llmFeedback: JSON.stringify({
            console: title,
            columns: receipt.columns,
            rowCount: receipt.rowCount,
            ...(currentEgressPolicy().allowRowSamples
              ? { sampleRows: receipt.rows.slice(0, 25) }
              : { sampleRowsWithheld: "Row data is not shared with the AI (privacy setting)." }),
          }),
          receipt: { objectId: obj.id, operationId, status: "completed" },
        };
      }

      case "open_er_diagram": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const options = parseErDiagramOptions(args);
        if (options.table && !isTableAllowed(currentEgressPolicy(), options.table)) {
          throw new Error("The requested table is hidden from the agent by the AI privacy settings.");
        }
        const label =
          typeof args.title === "string" && args.title.trim()
            ? args.title.trim()
            : `ER Diagram${database ? `: ${database}` : ""}`;
        const obj = erObject(
          { id: connId, db_type: dbType },
          label,
          database
        );
        const ws = useWorkspaceStore.getState();
        const operationId = `er-${crypto.randomUUID()}`;
        ws.openObject(obj);
        ws.setPendingErDiagram(obj.id, { ...options, operationId, connId, database: obj.database });
        const receipt = await awaitErDiagramReceipt(operationId, CONSOLE_RUN_TIMEOUT_MS);
        if (!receipt) {
          ws.clearPendingErDiagram(obj.id, operationId);
          return {
            status: "completed", resultSummary: "ER diagram action was not confirmed",
            llmFeedback: "The ER diagram action was NOT confirmed by the UI. Do not claim the diagram loaded or the requested focus was applied.",
            receipt: { objectId: obj.id, operationId, status: "unconfirmed" },
          };
        }
        if (receipt.status === "error") {
          const error = redactBlockedReferences(currentEgressPolicy(), receipt.error ?? "ER diagram action failed.");
          return { status: "error", resultSummary: error, llmFeedback: error, error,
            receipt: { objectId: obj.id, operationId, status: "error" } };
        }
        const tables = filterAllowedTables(currentEgressPolicy(), receipt.tables, (name) => name);
        return {
          status: "completed",
          resultSummary: options.table ? `ER Diagram: ${options.table} (${options.focusDepth === "all" ? "all connected" : "direct relations"})` : "Opened ER Diagram",
          llmFeedback: JSON.stringify({ diagram: obj.id, applied: true, table: options.table,
            focusDepth: options.focusDepth, onlyRelated: options.onlyRelated,
            tables, viewMode: options.viewMode, layout: options.layout }),
          receipt: { objectId: obj.id, operationId, status: "applied" },
        };
      }

      case "open_compare_sync": {
        if (!connId) {
          throw new Error("No active database connection.");
        }
        const label =
          typeof args.title === "string" && args.title.trim()
            ? args.title.trim()
            : "Schema & Data Compare";
        const obj = compareObject({ id: connId, db_type: dbType }, label);
        useWorkspaceStore.getState().openObject(obj);
        return {
          status: "completed",
          resultSummary: `Opened Schema & Data Compare`,
          llmFeedback: `Opened Schema & Data Compare tab in workspace.`,
        };
      }

      case "save_sql_snippet": {
        const name = String(args.name ?? args.title ?? "Agent Snippet").trim();
        const sql = String(args.sql ?? args.query ?? "").trim();
        if (!sql) {
          throw new Error("Missing `sql` argument.");
        }
        await saveAgentSqlSnippet(name, sql);
        return {
          status: "completed",
          resultSummary: `Saved snippet "${name}"`,
          llmFeedback: `Saved SQL snippet "${name}" to Saved Queries.`,
        };
      }

      case "save_memory": {
        const name = String(args.name ?? args.title ?? "Database Note").trim();
        const content = String(args.content ?? args.note ?? "").trim();
        if (!content) {
          throw new Error("Missing `content` argument.");
        }
        if (!call.target) {
          throw new Error(
            "Memories are saved per connection; connect to a database first."
          );
        }
        assertNotBlocked(`${name}\n${content}`);
        const now = Date.now();
        const currentSettings = useSettingsStore.getState().settings;
        const newMemory: AgentKnowledgeItem = {
          id: `mem-${now}-${Math.random().toString(36).slice(2, 6)}`,
          name,
          kind: "memory",
          scope: "connection",
          db_engines: [],
          connection_ids: [call.target.connId],
          enabled: true,
          content,
          updated_at: now,
          provenance: "inferred",
          evidence: `Saved by the agent on "${call.target.connName}"`,
          verified_at: now,
        };
        const updatedSettings = {
          ...currentSettings,
          ai: {
            ...currentSettings.ai,
            rules: [newMemory, ...(currentSettings.ai.rules ?? [])],
          },
        };
        // Report success only once persistence confirms it; otherwise roll back.
        useSettingsStore.getState().setSettings(updatedSettings);
        try {
          await persistSettings(updatedSettings);
        } catch (persistErr) {
          useSettingsStore.getState().setSettings(currentSettings);
          const reason =
            persistErr instanceof Error ? persistErr.message : String(persistErr);
          throw new Error(`Memory was not saved: ${reason}`);
        }
        return {
          status: "completed",
          resultSummary: `Saved memory "${name}"`,
          llmFeedback: `Saved memory "${name}" for connection "${call.target.connName}". It is marked as agent-inferred until the user confirms it.`,
        };
      }

      case "use_skill": {
        const skillName = String(
          args.name ?? args.skill_name ?? args.skill ?? ""
        ).trim();
        if (!skillName) {
          throw new Error("Missing `name` argument.");
        }
        const allRules = useSettingsStore.getState().settings.ai.rules ?? [];
        const lower = skillName.toLowerCase();
        const matchedSkill = allRules.find(
          (r) =>
            r.kind === "skill" &&
            (r.name.toLowerCase() === lower ||
              r.name.toLowerCase().includes(lower) ||
              lower.includes(r.name.toLowerCase()))
        );
        if (!matchedSkill) {
          throw new Error(`Skill "${skillName}" not found.`);
        }
        return {
          status: "completed",
          resultSummary: `Activated skill "${matchedSkill.name}"`,
          llmFeedback: `Skill "${matchedSkill.name}" (${matchedSkill.description || ""}):\n${matchedSkill.content}`,
        };
      }

      default:
        throw new Error(`Unsupported tool: ${call.name}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // The error text is fed back to the model; DB errors can name a hidden table.
    const safeMsg = redactBlockedReferences(currentEgressPolicy(), msg);
    if (WRITE_TOOL_NAMES.has(call.name) && LOST_CONNECTION_PATTERN.test(msg)) {
      // The statement may or may not have been applied: never invite a blind retry.
      return {
        status: "error",
        resultSummary: `Outcome unknown: ${safeMsg}`,
        llmFeedback: `OUTCOME UNKNOWN for ${call.name}: ${safeMsg}. The connection failed while the write was in flight, so it may or may not have been applied. Do NOT retry it. Read the current data to find out, then tell the user.`,
        error: `Outcome unknown: ${safeMsg}`,
      };
    }
    return {
      status: "error",
      resultSummary: safeMsg,
      llmFeedback: `Error executing ${call.name}: ${safeMsg}`,
      error: safeMsg,
    };
  }
}
