import { useState } from "react";
import { Alert, Badge, Button, CodeBlock } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { runQuery, runReadOnlyQuery } from "../explorer/schemaApi";
import { saveAgentSqlSnippet } from "./agentApi";
import { isMutationSql } from "./agentMarkdownParser";
import { AgentResultTable } from "./AgentResultTable";

const INLINE_RESULT_MAX_ROWS = 25;
const SNIPPET_TITLE_MAX = 36;

interface InlineRunOutcome {
  loading: boolean;
  columns?: string[];
  rows?: unknown[][];
  rowCount?: number;
  durationMs?: number;
  error?: string;
}

interface AgentMarkdownCodeBlockProps {
  lang: string;
  content: string;
  connId?: string | null;
  namespace?: string | null;
  onOpenInConsole: (code: string) => void;
}

export function AgentMarkdownCodeBlock({
  lang,
  content,
  connId,
  namespace,
  onOpenInConsole,
}: AgentMarkdownCodeBlockProps) {
  const { t } = useTranslation();
  const [outcome, setOutcome] = useState<InlineRunOutcome | null>(null);
  const [notice, setNotice] = useState<{
    tone: "success" | "destructive";
    text: string;
  } | null>(null);
  const isMutation = isMutationSql(content);

  const handleRunInline = async () => {
    if (!connId) return;
    setOutcome({ loading: true });
    const started = performance.now();
    const ns = namespace?.trim() || undefined;
    try {
      // The backend decides what counts as a read: only SQL we flag as a mutation
      // (badge + destructive button) goes through the generic path.
      const res = isMutation
        ? await (ns ? runQuery(connId, content, ns) : runQuery(connId, content))
        : await (ns
            ? runReadOnlyQuery(connId, content, ns)
            : runReadOnlyQuery(connId, content));
      setOutcome({
        loading: false,
        columns: res.columns ?? [],
        rows: (res.rows ?? []).slice(0, INLINE_RESULT_MAX_ROWS).map((r) => [...r]),
        rowCount: res.rows?.length ?? res.rows_affected ?? 0,
        durationMs: Math.round(performance.now() - started),
      });
    } catch (e) {
      setOutcome({
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const handleSaveSnippet = async () => {
    const firstLine =
      content
        .split(/\r?\n/)
        .find((l) => l.trim().length > 0)
        ?.trim()
        .slice(0, SNIPPET_TITLE_MAX) || "Agent SQL";
    try {
      await saveAgentSqlSnippet(`Agent: ${firstLine}`, content);
      setNotice({ tone: "success", text: t("agentSavedSnippetToast") });
    } catch (e) {
      setNotice({
        tone: "destructive",
        text: e instanceof Error ? e.message : t("agentSnippetSaveFailed"),
      });
    }
  };

  const language = lang === "json" ? "json" : "sql";

  return (
    <div className="space-y-2">
      <CodeBlock
        code={content}
        language={language}
        title={
          <span className="inline-flex items-center gap-2">
            <span>{(lang || "sql").toUpperCase()}</span>
            <Badge tone={isMutation ? "warning" : "success"} size="xs">
              {isMutation ? t("agentSqlMutationBadge") : t("agentSqlReadOnlyBadge")}
            </Badge>
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-1">
            {connId && (
              <Button
                size="sm"
                icon="play"
                variant={isMutation ? "destructive" : undefined}
                data-testid="agent-run-inline-sql-btn"
                loading={outcome?.loading}
                onClick={() => void handleRunInline()}
              >
                {outcome?.loading ? t("agentRunningInlineBtn") : t("agentRunInlineBtn")}
              </Button>
            )}
            <Button
              size="sm"
              icon="terminal"
              data-testid="agent-open-in-console-btn"
              onClick={() => onOpenInConsole(content)}
            >
              {t("agentOpenInConsoleBtn")}
            </Button>
            <Button
              size="sm"
              variant="borderless"
              data-testid="agent-save-snippet-btn"
              onClick={() => void handleSaveSnippet()}
            >
              {t("agentSaveSnippetBtn")}
            </Button>
          </div>
        }
      />

      {notice && (
        <Alert
          compact
          tone={notice.tone}
          onDismiss={() => setNotice(null)}
        >
          {notice.text}
        </Alert>
      )}

      {outcome && !outcome.loading && (
        <div data-testid="agent-inline-query-result" className="space-y-1.5">
          {outcome.error ? (
            <Alert compact tone="destructive" details={outcome.error}>
              {t("agentToolErrorBadge")}
            </Alert>
          ) : (
            <>
              <div className="flex items-center justify-between ed-t-mono-caption text-[var(--text-secondary)]">
                <span>
                  {outcome.rowCount ?? 0} {t("agentInlineResultRows")}
                </span>
                <span>{outcome.durationMs ?? 0}ms</span>
              </div>
              {outcome.columns && outcome.columns.length > 0 && (
                <AgentResultTable
                  columns={outcome.columns}
                  rows={outcome.rows ?? []}
                  maxRows={INLINE_RESULT_MAX_ROWS}
                />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
