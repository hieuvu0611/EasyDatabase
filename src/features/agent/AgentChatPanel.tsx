import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Sparkles } from "lucide-react";
import { useLayoutStore } from "../../stores/layoutStore";
import {
  useSettingsStore, getEffectiveModels, isModelProfileReady, type AgentKnowledgeItem,
} from "../../stores/settingsStore";
import { useSettings } from "../../hooks/useSettings";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { consoleObject, tableObject } from "../workspace/workspaceObjects";
import { useTranslation } from "../../hooks/useTranslation";
import { useToast } from "../../shared/ds";
import { Alert, Button, ConfirmDialog, EmptyState, ListRow, Spinner, type MenuEntry } from "../../shared/ds";
import { useAgentStore } from "./agentStore";
import { MAX_TOOL_STEPS } from "./agentRun";
import { openAgentPopoutWindow } from "./agentApi";
import { AgentMessageBubble } from "./AgentMessageBubble";
import { AgentRulesDrawer } from "./AgentRulesDrawer";
import { AgentPanelHeader } from "./AgentPanelHeader";
import { AgentPanelFrame } from "./AgentPanelFrame";
import { AgentComposer } from "./AgentComposer";
import { AgentHistoryDrawer } from "./AgentHistoryDrawer";
import { AgentConfigDrawer } from "./AgentConfigDrawer";
import { useAgentTarget } from "./useAgentTarget";
import { useAgentSend } from "./useAgentSend";
import type { SettingsTabId } from "../settings/SettingsShell";
import "./agent.css";

interface AgentChatPanelProps {
  onOpenSettings: (tab?: SettingsTabId) => void;
  isPopoutWindow?: boolean;
}

type DrawerId = "history" | "config" | "rules";

export function AgentChatPanel({ onOpenSettings, isPopoutWindow = false }: AgentChatPanelProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { agentLayoutMode, setAgentPanelOpen, setAgentLayoutMode } = useLayoutStore();
  const settings = useSettingsStore((s) => s.settings);
  const { saveSettings } = useSettings();
  const openObject = useWorkspaceStore((s) => s.openObject);
  const setPendingConsoleSql = useWorkspaceStore((s) => s.setPendingConsoleSql);

  const {
    threads, activeThreadId, selectedModelId, agentMode, sending, error,
    createThread, selectThread, deleteThread, clearActiveThread, setSelectedModelId, setAgentMode,
    attachedRuleIds, toggleAttachedRule, clearError, approveToolCall, rejectToolCall,
    cancelRun: cancelRunAction, continueRun: continueRunAction,
  } = useAgentStore();

  const [input, setInput] = useState("");
  const [pickedConnId, setPickedConnId] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<DrawerId | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const target = useAgentTarget(pickedConnId);
  const { activeConn, activeObj, database, namespace, env, knownTables } = target;
  const isProduction = env === "production";

  // Full auto is not allowed against production: fall back to auto-safe.
  useEffect(() => {
    if (isProduction && agentMode === "full-auto") {
      setAgentMode("auto-safe");
      toast(t("agentModeSwitchedFromFullAuto"), "info");
    }
  }, [isProduction, agentMode, setAgentMode, toast, t]);

  const enabledModels = useMemo(() => {
    const all = getEffectiveModels(settings.ai);
    const enabled = all.filter((m) => m.enabled);
    return enabled.length > 0 ? enabled : all;
  }, [settings.ai]);

  const effectiveModelId = useMemo(() => {
    const has = (id?: string | null) => Boolean(id) && enabledModels.some((m) => m.id === id);
    if (has(selectedModelId)) return selectedModelId as string;
    if (has(settings.ai.agent_model_id)) return settings.ai.agent_model_id as string;
    if (has(settings.ai.default_model_id)) return settings.ai.default_model_id as string;
    return enabledModels[0]?.id ?? "";
  }, [selectedModelId, settings.ai.agent_model_id, settings.ai.default_model_id, enabledModels]);

  const selectedProfile = enabledModels.find((m) => m.id === effectiveModelId) ?? enabledModels[0] ?? null;
  const isModelReady = selectedProfile ? isModelProfileReady(selectedProfile, settings.ai) : false;
  const modelOptions = useMemo(
    () => enabledModels.map((m) => ({ value: m.id, label: `${m.name} (${m.model})` })),
    [enabledModels]
  );

  const activeThread = useMemo(
    () => threads.find((th) => th.id === activeThreadId) ?? threads[0],
    [threads, activeThreadId]
  );
  const allRules = settings.ai.rules ?? [];

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [activeThread?.messages.length, sending]);

  const send = useAgentSend({
    conn: activeConn, activeObj, database, namespace, modelId: effectiveModelId, mode: agentMode,
    promptDraft: settings.ai.agent_system_prompt ?? "",
  });

  const handleOpenInConsole = useCallback(
    (code: string) => {
      if (!activeConn) {
        void navigator.clipboard.writeText(code);
        toast(t("agentCopiedCodeBtn"), "info");
        return;
      }
      const obj = consoleObject(
        { id: activeConn.id, db_type: activeConn.db_type },
        `${t("cmdConsoleLabel")}: ${activeConn.name}`,
        namespace ?? undefined
      );
      openObject(obj);
      setPendingConsoleSql(obj.id, { sql: code, title: t("agentToolbarBtn") });
    },
    [activeConn, namespace, openObject, setPendingConsoleSql, t, toast]
  );

  const handleOpenTable = useCallback(
    (tableName: string) => {
      if (!activeConn) return;
      openObject(tableObject({ id: activeConn.id, db_type: activeConn.db_type }, tableName, namespace ?? undefined));
    },
    [activeConn, namespace, openObject]
  );

  const saveInstructions = async (next: string) => {
    try {
      await saveSettings({
        ...settings,
        ai: { ...settings.ai, agent_model_id: effectiveModelId || null, agent_system_prompt: next.trim() },
      });
      setDrawer(null);
      toast(t("settingsSavedSuccess"), "success");
    } catch (e) {
      toast(`${t("settingsSavedFail")}: ${e}`, "error");
    }
  };

  const pingKnowledgeItem = (item: AgentKnowledgeItem) => {
    if (!attachedRuleIds.includes(item.id)) toggleAttachedRule(item.id);
    const token = `@"${item.name}"`;
    if (!input.includes(token)) setInput((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}${token} `);
    inputRef.current?.focus();
  };

  const starters = [
    t("agentStarterExplainSchema"), t("agentStarterWriteQuery"),
    t("agentStarterOptimize"), t("agentStarterDebug"),
  ];

  const menuItems: MenuEntry[] = [
    { label: t("agentMenuRules"), icon: "bot", onSelect: () => setDrawer("rules") },
    { label: t("agentMenuInstructions"), icon: "settings", onSelect: () => setDrawer("config") },
    ...(isPopoutWindow
      ? []
      : ([
          { separator: true },
          {
            label: agentLayoutMode === "maximized" ? t("agentLayoutDockRightTooltip") : t("agentLayoutMaximizedTooltip"),
            icon: "maximize",
            onSelect: () => setAgentLayoutMode(agentLayoutMode === "maximized" ? "dock-right" : "maximized"),
          },
          {
            label: t("agentLayoutPopoutTooltip"), icon: "external",
            onSelect: () => { openAgentPopoutWindow().catch((e) => toast(e instanceof Error ? e.message : String(e), "error")); },
          },
        ] as MenuEntry[])),
    { separator: true },
    { label: t("agentClearChatTooltip"), icon: "trash", danger: true, onSelect: () => setConfirmClear(true) },
  ];

  const approve = (messageId: string, toolCallId: string) => {
    if (!activeThread) return;
    void approveToolCall(activeThread.id, messageId, toolCallId);
  };

  return (
    <AgentPanelFrame isPopoutWindow={isPopoutWindow}>
      <AgentPanelHeader
        onNewChat={() => { createThread(t("agentUntitledThread")); setDrawer(null); }}
        onHistory={() => setDrawer((d) => (d === "history" ? null : "history"))}
        menuItems={menuItems}
        onClose={isPopoutWindow ? undefined : () => setAgentPanelOpen(false)}
      />

      <div className="ed-drawer-host flex-1 min-h-0 flex flex-col">
      <div className="ed-agent-stream" role="log" aria-label={t("agentMessagesLabel")}>
        {(!activeThread || activeThread.messages.length === 0) && (
          <div className="flex flex-col gap-2 py-4">
            <EmptyState
              icon={<Sparkles size={22} style={{ color: "var(--icon-purple)" }} />}
              title={t("agentEmptyStateTitle")}
              description={t("agentEmptyStateDesc")}
              size="inline"
            />
            <div className="ed-t-caption px-2">{t("agentSuggestionsLabel")}</div>
            <div role="listbox">
              {starters.map((promptText, i) => (
                <div key={i} data-testid={`agent-starter-${i}`}>
                  <ListRow
                    density="comfortable" leading="sparkles" label={promptText} disabled={sending}
                    onClick={() => { if (!sending) void send(promptText); }}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {activeThread?.messages.map((msg) => (
          <AgentMessageBubble
            key={msg.id} message={msg} connId={activeConn?.id ?? null}
            namespace={namespace}
            knownTables={knownTables}
            onOpenInConsole={handleOpenInConsole} onOpenTable={handleOpenTable}
            onApproveToolCall={approve}
            onRejectToolCall={(messageId, toolCallId) => {
              if (activeThread) rejectToolCall(activeThread.id, messageId, toolCallId);
            }}
          />
        ))}

        {(sending || activeThread?.run?.status === "awaiting_approval") && (
          <div data-testid="agent-sending-indicator" className="flex items-center gap-2 px-3 py-2 ed-t-caption">
            {sending && <Spinner size={15} />}
            <span>{activeThread?.run?.stopRequested ? t("agentStoppingStatus") : sending ? t("agentSendingStatus") : t("agentAwaitingApprovalStatus")}</span>
            <Button size="sm" icon="stop" data-testid="agent-stop-btn" onClick={() => activeThread && cancelRunAction(activeThread.id)}>
              {t("agentStopBtn")}
            </Button>
          </div>
        )}
        {!sending && activeThread?.run?.status === "cancelled" && (
          <div data-testid="agent-run-cancelled-alert">
            <Alert tone="info" compact>{t("agentRunCancelled")}</Alert>
          </div>
        )}

        {error && (
          <div data-testid="agent-error-banner">
            <Alert
              tone="destructive"
              onDismiss={clearError}
              actions={
                <Button size="sm" icon="settings" onClick={() => onOpenSettings("ai")}>
                  {t("agentOpenSettingsBtn")}
                </Button>
              }
            >
              {error}
            </Alert>
          </div>
        )}
        {activeThread?.run?.toolMode === "text" && activeThread.run.context.mode !== "ask" && (
          <div data-testid="agent-limited-mode-alert">
            <Alert tone="info" compact>{t("agentToolModeText")}</Alert>
          </div>
        )}
        {!sending && activeThread?.run?.status === "budget_exhausted" && (
          <div data-testid="agent-run-budget-alert">
            <Alert
              tone="warning"
              actions={
                <Button
                  size="sm"
                  data-testid="agent-continue-btn"
                  onClick={() => activeThread && void continueRunAction(activeThread.id)}
                >
                  {t("agentContinueBtn")}
                </Button>
              }
            >
              {t("agentRunBudgetExhausted").replace("{n}", String(MAX_TOOL_STEPS))}
            </Alert>
          </div>
        )}
        {!sending && !error && activeThread?.run?.status === "failed" && activeThread.run.error && (
          <div data-testid="agent-run-failed-alert">
            <Alert tone="destructive">{activeThread.run.error}</Alert>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      <AgentComposer
        input={input} onInputChange={setInput} inputRef={inputRef} onSend={(text) => void send(text)}
        connections={target.activeConnections} activeConnName={activeConn?.name ?? null}
        activeConnId={activeConn?.id ?? null} env={env} activeTabLabel={activeObj?.label ?? null}
        knownTables={knownTables} onPickConnection={setPickedConnId}
        modelOptions={modelOptions} selectedModelId={effectiveModelId} onModelChange={setSelectedModelId}
        isModelReady={isModelReady} mode={agentMode} onModeChange={setAgentMode}
        onOpenSettings={onOpenSettings}
      />

      {drawer === "history" && (
        <AgentHistoryDrawer
          threads={threads} activeThreadId={activeThread?.id}
          onSelect={selectThread} onDelete={deleteThread}
          onNew={() => createThread(t("agentUntitledThread"))} onClose={() => setDrawer(null)}
        />
      )}
      {drawer === "rules" && (
        <AgentRulesDrawer
          allRules={allRules} attachedRuleIds={attachedRuleIds}
          onClose={() => setDrawer(null)} onOpenSettings={() => onOpenSettings("ai")}
          onPingItem={pingKnowledgeItem} onTogglePin={(item) => toggleAttachedRule(item.id)}
        />
      )}
      {drawer === "config" && (
        <AgentConfigDrawer
          value={settings.ai.agent_system_prompt ?? ""} onSave={saveInstructions}
          onOpenSettings={() => onOpenSettings("ai")} onClose={() => setDrawer(null)}
        />
      )}
      </div>

      <ConfirmDialog
        open={confirmClear}
        title={t("agentClearChatConfirmTitle")}
        subtitle={t("agentClearChatConfirmBody")}
        confirmLabel={t("agentClearChatConfirmBtn")}
        confirmIcon="trash"
        variant="destructive-primary"
        onConfirm={() => { clearActiveThread(); setConfirmClear(false); }}
        onCancel={() => setConfirmClear(false)}
      />
    </AgentPanelFrame>
  );
}
