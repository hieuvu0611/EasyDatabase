import { memo, useEffect, useState } from "react";
import { Alert, Badge, Button, EmptyState, Icon } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { StatementLog } from "../../shared/types";
import type { ErrorRange } from "./errorLocation";

const INITIAL_VISIBLE_LOGS = 100;
const MAX_SQL_PREVIEW = 500;

interface ErrorMessageProps {
  error: string;
  location: ErrorRange | null;
  isFixing: boolean;
  canFix: boolean;
  onFix: () => void;
}

/** Messages tab content when the query failed: one destructive Alert with raw details + Copy. */
export function ConsoleErrorMessage({ error, location, isFixing, canFix, onFix }: ErrorMessageProps) {
  const { t } = useTranslation();
  const where = location
    ? t("sqlErrorLocation").replace("{line}", String(location.line)).replace("{col}", String(location.col))
    : null;
  return (
    <div className="flex-1 overflow-auto min-h-0 p-3">
      <Alert
        tone="destructive"
        title={t("executionError")}
        details={error}
        actions={
          <Button
            size="sm"
            icon="sparkles"
            loading={isFixing}
            disabled={!canFix}
            disabledReason={t("sqlNoConnections")}
            onClick={onFix}
          >
            {t("fixWithAi")}
          </Button>
        }
      >
        {where ?? error.split("\n")[0]}
      </Alert>
    </div>
  );
}

interface ExecutionMessagesProps {
  logs: StatementLog[];
  totalAffected: number | null;
  elapsed: number | null;
}

export const ExecutionMessagesPanel = memo(function ExecutionMessagesPanel({
  logs,
  totalAffected,
  elapsed,
}: ExecutionMessagesProps) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    setShowAll(false);
  }, [logs]);

  const visibleLogs = showAll || logs.length <= INITIAL_VISIBLE_LOGS ? logs : logs.slice(0, INITIAL_VISIBLE_LOGS);

  if (logs.length === 0) {
    return (
      <EmptyState
        size="inline"
        icon="check-circle"
        tone="success"
        title={
          totalAffected !== null
            ? `${totalAffected} ${t("rows")} ${t("rowsAffected")}`
            : t("queryReturnedNoRows")
        }
        description={elapsed !== null ? `${elapsed}ms` : undefined}
      />
    );
  }

  return (
    <div className="flex-1 overflow-y-auto min-h-0 p-3 flex flex-col gap-2">
      <div className="flex items-center gap-2 ed-t-label shrink-0">
        <Icon name="check-circle" size={15} />
        <span>{`${logs.length} ${t("statementCount")}`}</span>
        {elapsed !== null && <span className="text-muted tabular-nums">{elapsed}ms</span>}
        {totalAffected !== null && (
          <Badge tone="accent">{`${totalAffected} ${t("rows")} ${t("totalAffected")}`}</Badge>
        )}
      </div>
      {visibleLogs.map((log, idx) => (
        <div key={idx} className="flex flex-col gap-1 p-2 border border-[var(--separator)] rounded-[var(--radius-control)]">
          <div className="flex items-center justify-between ed-t-label">
            <div className="flex items-center gap-2">
              <Icon name={log.status === "success" ? "check-circle" : "x-circle"} size={15} />
              <span>#{idx + 1}</span>
              {log.rows_affected !== null && <span>{log.rows_affected} {t("rows")} {t("rowsAffected")}</span>}
              {log.rows_count !== null && <span>{log.rows_count} {t("rows")}</span>}
            </div>
            <span className="ed-t-caption">{log.elapsed_ms}ms</span>
          </div>
          <pre className="ed-t-mono whitespace-pre-wrap break-all pl-5">
            {log.sql.length > MAX_SQL_PREVIEW ? `${log.sql.slice(0, MAX_SQL_PREVIEW)}…` : log.sql}
          </pre>
          {log.error ? <Alert tone="destructive" compact details={log.error}>{log.error.split("\n")[0]}</Alert> : null}
        </div>
      ))}
      {!showAll && logs.length > INITIAL_VISIBLE_LOGS && (
        <Button size="sm" className="self-center" onClick={() => setShowAll(true)}>
          {t("showAllStatements")} ({logs.length})
        </Button>
      )}
    </div>
  );
});
