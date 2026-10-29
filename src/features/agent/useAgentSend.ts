import { useCallback } from "react";
import { useSettingsStore } from "../../stores/settingsStore";
import type { OpenObject } from "../../stores/workspaceStore";
import { useAgentStore } from "./agentStore";
import { buildActiveRulesContext, buildSafeAgentSchemaContext } from "./agentApi";
import type { AgentMode } from "./agentTypes";
import { useAgentContextStore } from "./agentContextStore";
import { formatSharedContext } from "./shareWithAgent";
import { currentEgressPolicy, findBlockedReference, isTableAllowed } from "../../lib/egressPolicy";

interface TargetConn {
  id: string;
  db_type: string;
}

interface UseAgentSendArgs {
  conn: TargetConn | null;
  activeObj: OpenObject | null;
  database?: string | null;
  namespace: string | null;
  modelId: string;
  mode: AgentMode;
  promptDraft: string;
}

/** Text of the active console tab / table sent as "active tab" context (not UI text). */
function activeTabContext(obj: OpenObject | null): string | null {
  if (!obj) return null;
  const policy = currentEgressPolicy();
  if (obj.type === "sql-console") {
    try {
      const rawTabs =
        localStorage.getItem(`easydatabase_console_tabs_${obj.id}`) ??
        localStorage.getItem(`easydatabase_console_tabs_${obj.connId}`);
      const activeTabId =
        localStorage.getItem(`easydatabase_console_active_tab_${obj.id}`) ??
        localStorage.getItem(`easydatabase_console_active_tab_${obj.connId}`);
      if (rawTabs) {
        const parsed = JSON.parse(rawTabs) as Array<{ id: string; title: string; query: string }>;
        const tab = parsed.find((item) => item.id === activeTabId) ?? parsed[0];
        const blocked = tab?.query ? findBlockedReference(policy, tab.query) : null;
        if (tab?.query?.trim() && !blocked) return `SQL Console (${tab.title}):\n${tab.query.trim().slice(0, 4000)}`;
      }
    } catch { /* ignore storage parse error */ }
    return `Active Tab: SQL Console (${obj.label})`;
  }
  if (!obj.type || obj.type === "table") {
    if (obj.table && !isTableAllowed(policy, obj.table)) return null;
    return `Active Table View: ${obj.database ? `${obj.database}.` : ""}${obj.table}`;
  }
  return `Active Workspace Tab: ${obj.label} (${obj.type})`;
}

/** Builds the context for one message (schema, tab, rules) and hands it to the store. */
export function useAgentSend({
  conn,
  activeObj,
  database,
  namespace,
  modelId,
  mode,
  promptDraft,
}: UseAgentSendArgs) {
  const settings = useSettingsStore((s) => s.settings);
  const {
    attachedRuleIds, includeSchemaContext, includeActiveTabContext, sending, sendMessage,
  } = useAgentStore();

  return useCallback(
    async (text: string) => {
      const content = text.trim();
      if (!content || sending) return;

      const isPostgres = conn?.db_type === "postgres";
      const schemaNamespace = isPostgres
        ? activeObj?.database ?? namespace ?? null
        : activeObj?.database ?? namespace ?? null;
      const schemaContext =
        includeSchemaContext && conn
          ? await buildSafeAgentSchemaContext(
              conn.id,
              settings.ai.context_blacklist_tables,
              schemaNamespace
            )
          : null;
      const rulesContext = buildActiveRulesContext(settings.ai.rules ?? [], {
        dbType: conn?.db_type ?? null,
        connId: conn?.id ?? null,
        manualIds: attachedRuleIds,
        userPrompt: content,
      });

      const sharedContext = useAgentContextStore.getState().shared;
      const tabContext = includeActiveTabContext ? activeTabContext(activeObj) : null;
      const activeContext =
        [tabContext, formatSharedContext(sharedContext)].filter(Boolean).join("\n\n") || null;
      useAgentContextStore.getState().clear();

      await sendMessage({
        content,
        schemaContext,
        activeContext,
        sharedContext,
        modelId: modelId || null,
        agentSystemPrompt: promptDraft.trim() || settings.ai.agent_system_prompt || null,
        dbType: conn?.db_type ?? null,
        connId: conn?.id ?? null,
        database: database !== undefined ? database : namespace,
        schema: isPostgres ? activeObj?.database ?? namespace ?? null : null,
        rulesContext: rulesContext || null,
        agentMode: mode,
      });
    },
    [
      sending, includeSchemaContext, includeActiveTabContext, conn, activeObj, database, namespace, modelId, mode,
      promptDraft, attachedRuleIds, sendMessage,
      settings.ai.context_blacklist_tables, settings.ai.agent_system_prompt, settings.ai.rules,
    ]
  );
}
