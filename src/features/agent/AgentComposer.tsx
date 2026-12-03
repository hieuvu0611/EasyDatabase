import { useAgentContextStore } from "./agentContextStore";
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { Send } from "lucide-react";
import { useSettingsStore } from "../../stores/settingsStore";
import { useTranslation } from "../../hooks/useTranslation";
import {
  Alert, Button, EnvironmentBadge, MenuButton, Select, Textarea,
  type Env, type MenuEntry, type SelectOption,
} from "../../shared/ds";
import { useAgentStore } from "./agentStore";
import type { AgentMode } from "./agentTypes";
import {
  AgentMentionMenu, buildMentionCandidates, extractActiveMentionQuery, type MentionCandidate,
} from "./AgentMentionMenu";
import { AgentComposerContext } from "./AgentComposerContext";
import "./agent.css";
import type { SettingsTabId } from "../settings/SettingsShell";

interface ConnOption {
  id: string;
  name: string;
}

interface AgentComposerProps {
  input: string;
  onInputChange: (next: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (text: string) => void;
  connections: ConnOption[];
  activeConnName: string | null;
  activeConnId: string | null;
  env: Env;
  activeTabLabel: string | null;
  knownTables: string[];
  onPickConnection: (id: string) => void;
  modelOptions: SelectOption[];
  selectedModelId: string;
  onModelChange: (id: string) => void;
  isModelReady: boolean;
  mode: AgentMode;
  onModeChange: (mode: AgentMode) => void;
  onOpenSettings: (tab?: SettingsTabId) => void;
}

const MODES: AgentMode[] = ["ask", "supervised", "auto-safe", "full-auto"];

/** Bottom dock: target connection, context chips, message box, model + mode + send. */
export function AgentComposer(props: AgentComposerProps) {
  const { t } = useTranslation();
  const { input, onInputChange, inputRef, env, mode } = props;
  const storedRules = useSettingsStore((s) => s.settings.ai.rules);
  const allRules = useMemo(() => storedRules ?? [], [storedRules]);
  const {
    attachedRuleIds, includeSchemaContext, includeActiveTabContext, sending,
    toggleAttachedRule, setIncludeSchemaContext, setIncludeActiveTabContext,
  } = useAgentStore();

  const sharedContext = useAgentContextStore((s) => s.shared);
  const removeShared = useAgentContextStore((s) => s.remove);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [dismissedMentionStart, setDismissedMentionStart] = useState<number | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionState = useMemo(() => extractActiveMentionQuery(input), [input]);
  const mentionDismissed = mentionState.active && dismissedMentionStart === mentionState.startIndex;
  const showMentionMenu = (mentionState.active && !mentionDismissed) || pickerOpen;

  useEffect(() => {
    if (!mentionState.active) setDismissedMentionStart(null);
  }, [mentionState.active]);

  const candidates = useMemo(
    () =>
      buildMentionCandidates({
        query: mentionState.active ? mentionState.query : "",
        rules: allRules,
        knownTables: props.knownTables,
        connName: props.activeConnName,
        activeTabLabel: props.activeTabLabel,
      }),
    [mentionState, allRules, props.knownTables, props.activeConnName, props.activeTabLabel]
  );

  useEffect(() => { setMentionIndex(0); }, [mentionState.query, candidates.length]);

  const selectMention = useCallback(
    (cand: MentionCandidate) => {
      if (cand.kind === "schema") setIncludeSchemaContext(true);
      else if (cand.kind === "tab") setIncludeActiveTabContext(true);
      else if (cand.ruleId && !attachedRuleIds.includes(cand.ruleId)) toggleAttachedRule(cand.ruleId);

      if (mentionState.active && mentionState.startIndex >= 0) {
        onInputChange(`${input.slice(0, mentionState.startIndex)}${cand.insertText}`);
      } else if (cand.insertText) {
        onInputChange(`${input}${input && !input.endsWith(" ") ? " " : ""}${cand.insertText}`);
      }
      setPickerOpen(false);
      setDismissedMentionStart(null);
      inputRef.current?.focus();
    },
    [mentionState, input, attachedRuleIds, toggleAttachedRule, setIncludeSchemaContext,
      setIncludeActiveTabContext, onInputChange, inputRef]
  );

  const send = () => {
    const text = input.trim();
    if (!text || sending) return;
    onInputChange("");
    setPickerOpen(false);
    setDismissedMentionStart(null);
    props.onSend(text);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (showMentionMenu && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setPickerOpen(false);
      if (mentionState.active) setDismissedMentionStart(mentionState.startIndex);
      return;
    }
    if (showMentionMenu && candidates.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setMentionIndex((i) => (i + step + candidates.length) % candidates.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        const target = candidates[mentionIndex] ?? candidates[0];
        if (target) selectMention(target);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const explicitItems = useMemo(
    () => allRules.filter((r) => attachedRuleIds.includes(r.id)),
    [allRules, attachedRuleIds]
  );

  const connItems: MenuEntry[] = [
    { heading: t("agentTargetHeading") },
    ...props.connections.map((c) => ({
      label: c.id === props.activeConnId ? `${c.name} ✓` : c.name,
      icon: "database",
      onSelect: () => props.onPickConnection(c.id),
    })),
  ];

  const modeLabels: Record<AgentMode, string> = {
    ask: t("agentModeAskShort"),
    supervised: t("agentModeSupervisedShort"),
    "auto-safe": t("agentModeAutoSafeShort"),
    "full-auto": t("agentModeFullAutoShort"),
  };
  const modeDescs: Record<AgentMode, string> = {
    ask: t("agentModeAskDesc"),
    supervised: t("agentModeSupervisedDesc"),
    "auto-safe": t("agentModeAutoSafeDesc"),
    "full-auto": t("agentModeFullAutoDesc"),
  };
  const isProd = env === "production";
  const modeOptions: SelectOption[] = MODES.map((m) => ({
    value: m,
    label: modeLabels[m],
    disabled: m === "full-auto" && isProd,
  }));

  return (
    <div className="ed-agent-composer">
      {showMentionMenu && (
        <AgentMentionMenu candidates={candidates} selectedIndex={mentionIndex} onSelect={selectMention} />
      )}

      {!props.isModelReady && (
        <div data-testid="agent-no-key-warning">
          <Alert
            tone="warning"
            compact
            title={t("agentNoKeyWarningTitle")}
            actions={
              <Button
                size="sm" variant="primary" icon="settings"
                data-testid="agent-open-settings-btn" onClick={() => props.onOpenSettings("ai")}
              >
                {t("agentOpenSettingsBtn")}
              </Button>
            }
          />
        </div>
      )}

      <div className="ed-agent-target" data-testid="agent-target">
        <MenuButton
          items={connItems}
          align="start"
          label={t("agentTargetLabel")}
          trigger={
            <Button
              size="sm" variant="secondary" icon="database"
              data-testid="agent-target-btn" disabled={props.connections.length === 0}
              disabledReason={t("agentTargetNoneHint")}
            >
              {props.activeConnName ?? t("agentTargetNone")}
            </Button>
          }
        />
        {props.activeConnName && <EnvironmentBadge env={env} />}
      </div>

      <AgentComposerContext
        connName={props.activeConnName}
        activeTabLabel={props.activeTabLabel}
        includeSchemaContext={includeSchemaContext}
        includeActiveTabContext={includeActiveTabContext}
        explicitAttachedItems={explicitItems}
        sharedContext={sharedContext}
        onRemoveShared={removeShared}
        onToggleMentionPicker={() => { setDismissedMentionStart(null); setPickerOpen((v) => !v); inputRef.current?.focus(); }}
        onToggleSchema={setIncludeSchemaContext}
        onToggleActiveTab={setIncludeActiveTabContext}
        onRemoveAttachedRule={(id) => toggleAttachedRule(id)}
      />

      <Textarea
        ref={inputRef}
        data-testid="agent-chat-input" rows={3} value={input}
        onChange={(e) => onInputChange(e.target.value)} onKeyDown={onKeyDown}
        placeholder={t("agentInputPlaceholder")}
      />

      <div className="ed-agent-composer-foot">
        <div className="min-w-0 flex-1">
          <Select
            data-testid="agent-model-select"
            aria-label={t("agentModelSelectLabel")}
            value={props.selectedModelId}
            options={props.modelOptions.length ? props.modelOptions : [{ value: "", label: t("agentNoModelOption") }]}
            onChange={(e) => props.onModelChange(e.target.value)}
          />
        </div>
        <div style={{ flex: "0 0 112px" }} data-testid="agent-mode-select">
          <Select
            aria-label={t("agentModeSelectLabel")}
            value={mode}
            options={modeOptions}
            onChange={(e) => props.onModeChange(e.target.value as AgentMode)}
          />
        </div>
        <Button
          variant="primary" icon={<Send size={16} />}
          data-testid="agent-send-btn" aria-label={t("agentSendBtnLabel")}
          onClick={send}
          disabled={sending || !input.trim()}
          disabledReason={sending ? t("agentSendingStatus") : t("agentSendDisabledEmpty")}
        />
      </div>
      <p className="ed-t-caption m-0" data-testid="agent-mode-desc">
        {isProd ? `${modeDescs[mode]} ${t("agentModeFullAutoProdOff")}` : modeDescs[mode]}
      </p>
    </div>
  );
}
