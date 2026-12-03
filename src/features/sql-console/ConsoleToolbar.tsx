import { Button, EnvironmentBadge, IconButton, MenuButton, Select, Toolbar, Tooltip, Input } from "../../shared/ds";
import type { Env } from "../../shared/ds";
import { Bookmark, MessageSquareText, Wand2, Zap } from "lucide-react";
import { useTranslation } from "../../hooks/useTranslation";

export type SidePanelTab = "snippets" | "history";

interface ConnectionOption {
  id: string;
  name: string;
}

export interface ConsoleToolbarProps {
  connections: ConnectionOption[];
  connId: string;
  onConnChange: (id: string) => void;
  env?: Env;
  isMongo: boolean;
  mongoDbs: string[];
  mongoDb: string;
  onMongoDbChange: (db: string) => void;
  /** No connection selected / available. */
  noConn: boolean;
  running: boolean;
  canStop: boolean;
  cooperativeStop: boolean;
  stopping: boolean;
  onStop: () => void;
  hasQueryText: boolean;
  supportsSqlTools: boolean;
  analyzingPlan: boolean;
  explaining: boolean;
  aiOpen: boolean;
  sidePanel: SidePanelTab | null;
  onRun: () => void;
  onRunAll: () => void;
  onFormat: () => void;
  onAnalyzePlan: () => void;
  onExplainAi: () => void;
  onToggleAi: () => void;
  onAskAgent: () => void;
  onToggleSidePanel: (tab: SidePanelTab) => void;
}

const RUN_SHORTCUT = "⌘+↵";
const RUN_ALL_SHORTCUT = "⌘+⇧+↵";

/** Three groups: context (left), run (centre), tools (right). Run is the only primary. */
export function ConsoleToolbar(p: ConsoleToolbarProps) {
  const { t } = useTranslation();
  const keepEditorFocus = (e: React.MouseEvent) => e.preventDefault();
  const cannotRun = p.noConn || p.running || !p.hasQueryText;
  const connOptions = p.noConn
    ? [{ value: "", label: t("sqlNoConnections") }]
    : p.connections.map((c) => ({ value: c.id, label: c.name }));

  return (
    <div data-testid="sql-console-toolbar" className="shrink-0">
      <Toolbar label={t("sqlToolbarLabel")} className="flex-wrap min-w-0 py-1">
        <Toolbar.Group>
          <div className="min-w-0 max-w-[180px]">
            <Select
              size="sm"
              value={p.connId}
              options={connOptions}
              disabled={p.noConn}
              aria-label={t("sqlConnectionLabel")}
              onChange={(e) => p.onConnChange(e.target.value)}
            />
          </div>
          {p.isMongo && (
            <div className="min-w-0 max-w-[140px]">
              <Select
                size="sm"
                value={p.mongoDb}
                options={p.mongoDbs}
                placeholder={t("sqlMongoDbLabel")}
                aria-label={t("sqlMongoDbLabel")}
                onChange={(e) => p.onMongoDbChange(e.target.value)}
              />
            </div>
          )}
          {p.env ? <EnvironmentBadge env={p.env} /> : null}
        </Toolbar.Group>

        <Toolbar.Divider />

        <Toolbar.Group>
          <Tooltip label={t("sqlRunTip")} shortcut={RUN_SHORTCUT}>
            <Button
              variant="primary"
              icon="play"
              aria-label={t("runQueryBtn")}
              loading={p.running}
              disabled={cannotRun}
              disabledReason={p.noConn ? t("sqlNoConnections") : undefined}
              onMouseDown={keepEditorFocus}
              onClick={p.onRun}
            >
              <span className="ed-toolbar-btn-label">{t("runQueryBtn")}</span>
            </Button>
          </Tooltip>
          {p.canStop && (
            <Button variant="destructive" loading={p.stopping} disabled={p.stopping} onClick={p.onStop}>
              {t(p.cooperativeStop ? "sqlStopAfterStatement" : "sqlStopQuery")}
            </Button>
          )}
          {p.stopping && p.cooperativeStop && <span role="status" className="ed-t-caption">{t("sqlStopWaiting")}</span>}
          <MenuButton
            label={t("sqlRunMoreTip")}
            icon="chevron-down"
            items={[
              {
                label: t("runAllBtn"),
                icon: "play",
                shortcut: RUN_ALL_SHORTCUT,
                disabled: cannotRun,
                onSelect: p.onRunAll,
              },
            ]}
          />
        </Toolbar.Group>

        <Toolbar.Spacer />

        <Toolbar.Group>
          <IconButton
            icon={<Wand2 size={16} style={p.noConn || !p.hasQueryText ? undefined : { color: "var(--icon-purple)" }} />}
            label={t("sqlFormatTip")}
            disabled={p.noConn || !p.hasQueryText}
            onMouseDown={keepEditorFocus}
            onClick={p.onFormat}
          />
          {p.supportsSqlTools && (
            <IconButton
              icon={<Zap size={16} style={p.noConn || p.analyzingPlan || !p.hasQueryText ? undefined : { color: "var(--icon-amber)" }} />}
              label={t("sqlExplainPlanTip")}
              disabled={p.noConn || p.analyzingPlan || !p.hasQueryText}
              onMouseDown={keepEditorFocus}
              onClick={p.onAnalyzePlan}
            />
          )}
          {p.supportsSqlTools && (
            <IconButton
              icon="bot"
              label={t("sqlExplainAiTip")}
              disabled={p.noConn || p.explaining || !p.hasQueryText}
              onMouseDown={keepEditorFocus}
              onClick={p.onExplainAi}
            />
          )}
          <IconButton icon="sparkles" label={t("sqlAiGenerateTip")} pressed={p.aiOpen} onClick={p.onToggleAi} />
          <IconButton
            icon={<MessageSquareText size={16} style={p.noConn || !p.hasQueryText ? undefined : { color: "var(--icon-purple)" }} />}
            label={t("sqlAskAgentTip")}
            data-testid="console-ask-agent-btn"
            disabled={p.noConn || !p.hasQueryText}
            onMouseDown={keepEditorFocus}
            onClick={p.onAskAgent}
          />
          <Toolbar.Divider />
          <IconButton
            icon={<Bookmark size={16} style={{ color: "var(--icon-amber)" }} />}
            label={t("sqlSnippetsTip")}
            pressed={p.sidePanel === "snippets"}
            onClick={() => p.onToggleSidePanel("snippets")}
          />
          <IconButton
            icon="history"
            label={t("sqlHistoryTip")}
            pressed={p.sidePanel === "history"}
            onClick={() => p.onToggleSidePanel("history")}
          />
        </Toolbar.Group>
      </Toolbar>
    </div>
  );
}

interface AiPromptBarProps {
  value: string;
  loading: boolean;
  error: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
}

export function AiPromptBar({ value, loading, error, onChange, onSubmit }: AiPromptBarProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2 border-b border-[var(--separator)] bg-[var(--surface-secondary)] shrink-0">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          size="sm"
          className="flex-1"
          leadingIcon="sparkles"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSubmit();
            }
          }}
          placeholder={t("aiPromptPlaceholder")}
        />
        <Button
          size="sm"
          icon="sparkles"
          loading={loading}
          disabled={!value.trim()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onSubmit}
        >
          {t("aiGenerateBtn")}
        </Button>
      </div>
      {error && <p className="ed-t-mono" style={{ color: "var(--destructive)" }}>{error}</p>}
    </div>
  );
}
