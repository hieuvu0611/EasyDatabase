import type { ReactNode } from "react";
import { Button, EmptyState, Tabs } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { QueryResult } from "../../shared/types";
import type { ErrorRange } from "./errorLocation";
import { ConsoleErrorMessage, ExecutionMessagesPanel } from "./ConsoleMessages";
import { ResultsTable } from "./ResultsTable";

export type BottomTab = "results" | "messages";

interface Props {
  result: QueryResult | null;
  error: string;
  errorLocation: ErrorRange | null;
  elapsed: number | null;
  running: boolean;
  tab: BottomTab;
  onTabChange: (tab: BottomTab) => void;
  onExport: () => void;
  onAiFix: () => void;
  aiFixing: boolean;
  canFix: boolean;
  insights?: ReactNode;
}

/** The results-header summary: what came back, and how long it took (two facts, set apart by a gap, not a dot). */
function useSummary(result: QueryResult | null, elapsed: number | null, running: boolean, hasError: boolean): { fact: string | null; time: string } | null {
  const { t } = useTranslation();
  if (elapsed === null || running) return null;
  const time = `${elapsed}ms`;
  if (hasError || !result) return { fact: null, time };
  if (result.rows.length > 0) return { fact: `${result.rows.length} ${t("rows")}`, time };
  if (result.rows_affected !== null) return { fact: `${result.rows_affected} ${t("rows")} ${t("rowsAffected")}`, time };
  return { fact: t("sqlOkSummary"), time };
}

export function ConsoleResults({
  result, error, errorLocation, elapsed, running, tab, onTabChange, onExport, onAiFix, aiFixing, canFix, insights,
}: Props) {
  const { t } = useTranslation();
  const summary = useSummary(result, elapsed, running, error !== "");
  const hasRows = Boolean(result && result.rows.length > 0);
  const logCount = result?.execution_log?.length ?? 0;
  const hasOutput = Boolean(result) || error !== "";

  if (!hasOutput) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden" aria-label={t("sqlResultsPaneLabel")}>
        {insights}
        <EmptyState size="inline" icon="table" title={t("sqlResultsEmptyTitle")} description={t("sqlResultsEmptyDesc")} />
      </div>
    );
  }

  const messagesCount = error ? 1 : logCount > 0 ? logCount : undefined;
  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden" aria-label={t("sqlResultsPaneLabel")}>
      {insights}
      <div className="flex items-center gap-3 px-3 border-b border-[var(--separator)] shrink-0">
        <Tabs
          label={t("sqlResultsPaneLabel")}
          value={tab}
          onChange={(v) => onTabChange(v as BottomTab)}
          items={[
            { value: "results", label: t("resultsTab"), count: hasRows ? result?.rows.length : undefined },
            { value: "messages", label: t("messagesTab"), count: messagesCount },
          ]}
        />
        <span className="flex-1" />
        {summary && (
          <span className="ed-t-caption whitespace-nowrap inline-flex gap-3 tabular-nums">
            {summary.fact && <span>{summary.fact}</span>}
            <span className="text-muted">{summary.time}</span>
          </span>
        )}
        {tab === "results" && hasRows && (
          <Button size="sm" icon="download" onClick={onExport}>{t("exportCsvAction")}</Button>
        )}
      </div>
      <div className="flex-1 flex flex-col overflow-hidden min-h-0">
        {tab === "results" && result && hasRows ? (
          <ResultsTable result={result} />
        ) : error ? (
          <ConsoleErrorMessage
            error={error}
            location={errorLocation}
            isFixing={aiFixing}
            canFix={canFix}
            onFix={onAiFix}
          />
        ) : result ? (
          <ExecutionMessagesPanel logs={result.execution_log || []} totalAffected={result.rows_affected} elapsed={elapsed} />
        ) : null}
      </div>
    </div>
  );
}
