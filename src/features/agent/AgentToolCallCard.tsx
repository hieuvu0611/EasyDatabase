import { useState } from "react";
import {
  Database,
  Table2,
  Play,
  AlertTriangle,
  Terminal,
  GitBranch,
  BookmarkPlus,
  Brain,
  Wand2,
} from "lucide-react";
import {
  Badge,
  Button,
  CodeBlock,
  ConfirmDialog,
  EnvironmentBadge,
  IconButton,
  Spinner,
} from "../../shared/ds";
import type { AgentToolCall } from "./agentTypes";
import { useTranslation } from "../../hooks/useTranslation";
import { AgentResultTable } from "./AgentResultTable";
import { flattenPreview, getChangeSetPreview } from "./agentChangeSets";

export interface AgentToolCallCardProps {
  call: AgentToolCall;
  onApprove?: (toolCallId: string) => void;
  onReject?: (toolCallId: string) => void;
}

const WRITE_TOOLS: ReadonlySet<string> = new Set(["execute_write_query", "apply_row_changes"]);

const STATUS_BADGE = {
  pending_approval: { tone: "warning", icon: "alert", key: "agentToolPendingBadge" },
  running: { tone: "accent", icon: null, key: "agentToolRunningBadge" },
  completed: { tone: "success", icon: "check-circle", key: "agentToolCompletedBadge" },
  rejected: { tone: "neutral", icon: "x-circle", key: "agentToolRejectedBadge" },
  error: { tone: "destructive", icon: "x-circle", key: "agentToolErrorBadge" },
} as const;

export function AgentToolCallCard({
  call,
  onApprove,
  onReject,
}: AgentToolCallCardProps) {
  const { t } = useTranslation();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const getToolMeta = () => {
    switch (call.name) {
      case "list_tables":
        return { label: t("agentToolListTablesLabel"), Icon: Database, color: "var(--icon-blue)" };
      case "describe_table":
        return { label: t("agentToolDescribeTableLabel"), Icon: Table2, color: "var(--icon-blue)" };
      case "run_read_query":
        return { label: t("agentToolRunReadQueryLabel"), Icon: Play, color: "var(--icon-green)" };
      case "execute_write_query":
        return {
          label: t("agentToolExecuteWriteQueryLabel"),
          Icon: AlertTriangle,
          color: "var(--icon-amber)",
        };
      case "explain_query":
        return { label: t("agentToolExplainQueryLabel"), Icon: Play, color: "var(--icon-green)" };
      case "propose_row_changes":
        return { label: t("agentToolProposeRowChangesLabel"), Icon: Table2, color: "var(--icon-blue)" };
      case "apply_row_changes":
        return { label: t("agentToolApplyRowChangesLabel"), Icon: AlertTriangle, color: "var(--icon-amber)" };
      case "open_table_tab":
        return { label: t("agentToolOpenTableTabLabel"), Icon: Table2, color: "var(--icon-blue)" };
      case "open_sql_console":
        return { label: t("agentToolOpenSqlConsoleLabel"), Icon: Terminal, color: "var(--icon-teal)" };
      case "open_er_diagram":
        return { label: t("agentToolOpenErDiagramLabel"), Icon: GitBranch, color: "var(--icon-purple)" };
      case "open_compare_sync":
        return { label: t("agentToolOpenCompareSyncLabel"), Icon: GitBranch, color: "var(--icon-purple)" };
      case "save_sql_snippet":
        return { label: t("agentToolSaveSnippetLabel"), Icon: BookmarkPlus, color: "var(--icon-amber)" };
      case "save_memory":
        return { label: t("agentToolSaveMemoryLabel"), Icon: Brain, color: "var(--icon-purple)" };
      case "use_skill":
        return { label: t("agentToolUseSkillLabel"), Icon: Wand2, color: "var(--icon-purple)" };
      default:
        return { label: call.name, Icon: Terminal, color: "var(--icon-teal)" };
    }
  };

  const { label, Icon, color } = getToolMeta();
  const sqlArg =
    typeof call.arguments?.sql === "string"
      ? call.arguments.sql
      : typeof call.arguments?.query === "string"
        ? call.arguments.query
        : null;
  const tableArg =
    typeof call.arguments?.table === "string"
      ? call.arguments.table
      : typeof call.arguments?.table_name === "string"
        ? call.arguments.table_name
        : null;

  const isWrite = WRITE_TOOLS.has(call.name);
  const changePreview = call.name === "apply_row_changes" ? getChangeSetPreview(call.arguments?.token) : null;
  const previewFlat = changePreview ? flattenPreview(changePreview) : null;
  const badge = STATUS_BADGE[call.status];
  // Environment and label come from the target the call was proposed for,
  // never from the connection currently selected in the UI.
  const target = call.target ?? null;
  const needsConfirm = isWrite && target?.environment === "production";

  const handleApprove = () => {
    if (needsConfirm) {
      setConfirmOpen(true);
      return;
    }
    onApprove?.(call.id);
  };

  const handleConfirm = () => {
    setConfirmOpen(false);
    onApprove?.(call.id);
  };

  const copySql = () => {
    if (sqlArg) void navigator.clipboard?.writeText(sqlArg).catch(() => undefined);
  };

  return (
    <div
      data-testid={`agent-tool-card-${call.id}`}
      className="rounded-[var(--radius-control)] border border-[var(--separator)] bg-[var(--surface-secondary)] overflow-hidden space-y-2 p-2.5 ed-t-caption"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="shrink-0" style={{ color }}>
            <Icon size={16} />
          </span>
          <span className="ed-t-label truncate">{label}</span>
          {tableArg && (
            <Badge mono tone="accent">
              {tableArg}
            </Badge>
          )}
        </div>
        <Badge
          tone={badge.tone}
          icon={badge.icon ?? <Spinner size={14} />}
        >
          {t(badge.key)}
        </Badge>
      </div>

      {target && (
        <div
          data-testid={`agent-tool-target-${call.id}`}
          className="flex items-center gap-2 min-w-0"
        >
          <Database size={14} style={{ color: "var(--icon-blue)" }} />
          <span className="ed-t-caption truncate">{target.connName}</span>
          <EnvironmentBadge env={target.environment} />
        </div>
      )}

      {sqlArg ? (
        <CodeBlock
          code={sqlArg}
          language="sql"
          title={false}
          wrap
          maxHeight={160}
        />
      ) : (
        Object.keys(call.arguments ?? {}).length > 0 &&
        !tableArg && (
          <CodeBlock
            code={JSON.stringify(call.arguments, null, 2)}
            language="json"
            title={false}
            wrap
            maxHeight={160}
          />
        )
      )}

      {call.name === "apply_row_changes" && call.status === "pending_approval" && (
        previewFlat && changePreview ? (
          <div data-testid={`agent-change-preview-${call.id}`} className="space-y-1">
            <div className="ed-t-caption">
              {t("agentChangePreviewSummary")
                .replace("{rows}", String(changePreview.rows.length))
                .replace("{table}", changePreview.table)}
            </div>
            <AgentResultTable
              testId={`agent-change-preview-table-${call.id}`}
              columns={previewFlat.columns}
              rows={previewFlat.rows}
              totalRows={previewFlat.rows.length}
            />
          </div>
        ) : (
          <div className="ed-t-caption" data-testid={`agent-change-preview-missing-${call.id}`}>
            {t("agentChangePreviewMissing")}
          </div>
        )
      )}

      {call.resultSummary && (
        <div
          className="ed-t-mono-caption"
          style={{
            color:
              call.status === "error"
                ? "var(--destructive)"
                : "var(--text-secondary)",
          }}
        >
          {call.resultSummary}
        </div>
      )}

      {call.queryResult && call.queryResult.columns.length > 0 && (
        <AgentResultTable
          testId={`agent-tool-result-${call.id}`}
          columns={call.queryResult.columns}
          rows={call.queryResult.rows}
          totalRows={call.queryResult.rowCount}
        />
      )}

      {(call.status === "pending_approval" || sqlArg) && (
        <div className="flex items-center justify-end gap-2 pt-1 border-t border-[var(--separator)]">
          {sqlArg && (
            <IconButton
              icon="copy"
              label={t("agentToolCopySql")}
              onClick={copySql}
            />
          )}
          {call.status === "pending_approval" && (
            <>
              <Button
                size="sm"
                data-testid={`agent-tool-reject-${call.id}`}
                onClick={() => onReject?.(call.id)}
              >
                {t("agentToolRejectBtn")}
              </Button>
              <Button
                size="sm"
                variant={isWrite ? "destructive-primary" : "primary"}
                icon="play"
                data-testid={`agent-tool-approve-${call.id}`}
                onClick={handleApprove}
              >
                {t("agentToolApproveBtn")}
              </Button>
            </>
          )}
        </div>
      )}

      {needsConfirm && (
        <ConfirmDialog
          open={confirmOpen}
          title={t("agentToolProdConfirmTitle")}
          subtitle={t("agentToolProdConfirmSubtitle")}
          impact={[
            {
              label: t("agentToolProdConfirmSql"),
              value: sqlArg ?? (changePreview ? t("agentChangePreviewSummary").replace("{rows}", String(changePreview.rows.length)).replace("{table}", changePreview.table) : "-"),
              tone: "destructive",
            },
            {
              label: t("agentToolProdConfirmConn"),
              value: target?.connName ?? "-",
              tone: "warning",
            },
          ]}
          confirmText={target?.connName}
          confirmLabel={t("agentToolProdConfirmBtn")}
          cancelLabel={t("agentToolCancelBtn")}
          onConfirm={handleConfirm}
          onCancel={() => setConfirmOpen(false)}
        />
      )}
    </div>
  );
}
