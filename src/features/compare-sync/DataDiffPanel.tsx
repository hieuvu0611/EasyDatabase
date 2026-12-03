import { useRef, useState } from "react";
import { useVirtualizer, type Range } from "@tanstack/react-virtual";
import CodeMirror from "@uiw/react-codemirror";
import { sql } from "@codemirror/lang-sql";
import { oneDark } from "@codemirror/theme-one-dark";
import { useResolvedTheme } from "../../shared/ui/useTheme";
import { TableDataDiff, TableDiff } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";
import { blockAlignedIndexes } from "../object-view/rowRange";
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  SegmentedControl,
  Skeleton,
  Switch,
} from "../../shared/ds";

const SQL_EXTENSIONS = [sql()];
const MAX_INSERT_COLUMNS = 6;
const ESTIMATED_DIFF_ROW_HEIGHT = 40;
const INITIAL_DIFF_ROW_WINDOW = 30;
const ROW_BLOCK = 10;
const rangeExtractor = (range: Range) => blockAlignedIndexes(range, ROW_BLOCK);

interface DataDiffPanelProps {
  sourceEngine?: string;
  selectedTable: TableDiff | null;
  dataLoading: boolean;
  dataDiff: TableDataDiff | null;
  dmlScript: string;
  onChangeDmlScript: (val: string) => void;
  includeDeletes: boolean;
  onToggleIncludeDeletes: (include: boolean) => void;
  copied: boolean;
  onCopy: (text: string) => void;
}

type ViewMode = "rows" | "sql";

export function formatCellValue(val: unknown, sourceEngine?: string): string {
  if (val === null || val === undefined) return "NULL";
  if (sourceEngine === "postgres" && typeof val === "object" && !Array.isArray(val) && Object.keys(val).length === 1) {
    if ("$ed_composite" in val) {
      const composite = val.$ed_composite;
      if (composite && typeof composite === "object" && "fields" in composite && Array.isArray(composite.fields)) {
        return `(${composite.fields.map((field: unknown) => formatCellValue(field, sourceEngine)).join(", ")})`;
      }
    }
    if ("$ed_money_range" in val) {
      const range = val.$ed_money_range;
      if (range && typeof range === "object" && "empty" in range && typeof range.empty === "boolean" &&
          "lower" in range && "upper" in range && "lower_inc" in range && typeof range.lower_inc === "boolean" &&
          "upper_inc" in range && typeof range.upper_inc === "boolean") {
        if (range.empty) return "empty";
        const lower = range.lower == null ? "" : formatCellValue(range.lower, sourceEngine);
        const upper = range.upper == null ? "" : formatCellValue(range.upper, sourceEngine);
        return `${range.lower_inc ? "[" : "("}${lower}, ${upper}${range.upper_inc ? "]" : ")"}`;
      }
    }
  }
  if (sourceEngine === "postgres" && typeof val === "object" && !Array.isArray(val) && Object.keys(val).length === 1 && "$easydatabase_money" in val) {
    const money = val.$easydatabase_money;
    if (money && typeof money === "object" && "kind" in money && "value" in money &&
        (money.kind === "scalar" || money.kind === "array") && typeof money.value === "string") {
      return money.value;
    }
  }
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

const cellStyle = {
  padding: "var(--space-2) var(--space-3)",
  verticalAlign: "top" as const,
};

function pkText(map: Record<string, unknown> | undefined, fallback: unknown, sourceEngine?: string) {
  return map && Object.keys(map).length > 0
    ? Object.entries(map)
        .map(([k, v]) => `${k}=${formatCellValue(v, sourceEngine)}`)
        .join(", ")
    : formatCellValue(fallback, sourceEngine);
}

export function DataDiffPanel({
  sourceEngine,
  selectedTable,
  dataLoading,
  dataDiff,
  dmlScript,
  onChangeDmlScript,
  includeDeletes,
  onToggleIncludeDeletes,
  copied,
  onCopy,
}: DataDiffPanelProps) {
  const { t } = useTranslation();
  const isDark = useResolvedTheme() === "dark";
  const [viewMode, setViewMode] = useState<ViewMode>("rows");
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const insertCount = dataDiff?.inserts.length ?? 0;
  const updateCount = dataDiff?.updates.length ?? 0;
  const deleteCount = dataDiff?.deletes.length ?? 0;
  const visibleDeleteCount = includeDeletes ? deleteCount : 0;
  const totalRowChanges = insertCount + updateCount + deleteCount;
  const visibleRowCount =
    selectedTable && !dataLoading && dataDiff && viewMode === "rows"
      ? insertCount + updateCount + visibleDeleteCount
      : 0;

  const rowVirtualizer = useVirtualizer({
    count: visibleRowCount,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 40,
    overscan: 12,
    rangeExtractor,
    useFlushSync: false,
  });

  if (!selectedTable) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <EmptyState
          icon="table"
          title={t("csSelectDataTablePrompt")}
        />
      </div>
    );
  }

  const pkCols =
    dataDiff?.pk_columns && dataDiff.pk_columns.length > 0
      ? dataDiff.pk_columns
      : selectedTable.pk_columns && selectedTable.pk_columns.length > 0
        ? selectedTable.pk_columns
        : dataDiff?.pk_column
          ? [dataDiff.pk_column]
          : [];

  const renderBody = () => {
    if (dataLoading) {
      return (
        <div className="flex flex-col" style={{ gap: "var(--space-2)", padding: "var(--space-4)" }}>
          <Skeleton height={28} />
          <Skeleton height={28} />
          <Skeleton height={28} />
        </div>
      );
    }
    if (!dataDiff) {
      return (
        <div className="h-full flex items-center justify-center">
          <EmptyState icon="table" title={t("csDataComparisonUnavailable")} />
        </div>
      );
    }
    if (totalRowChanges === 0) {
      return (
        <div className="h-full flex items-center justify-center">
          <EmptyState
            tone="success"
            icon="check-circle"
            title={t("csDataFullySyncedTitle")}
            description={t("csDataFullySyncedDesc")}
          />
        </div>
      );
    }
    if (viewMode === "sql") {
      return (
        <CodeMirror
          value={dmlScript}
          onChange={onChangeDmlScript}
          extensions={SQL_EXTENSIONS}
          theme={isDark ? oneDark : "light"}
          editable={true}
          height="100%"
          aria-label={t("csDataSyncLabel")}
        />
      );
    }
    const measuredRows = rowVirtualizer.getVirtualItems();
    const rowIndices =
      measuredRows.length > 0
        ? measuredRows.map((v) => v.index)
        : Array.from(
            { length: Math.min(visibleRowCount, INITIAL_DIFF_ROW_WINDOW) },
            (_, i) => i
          );
    const totalHeight = rowVirtualizer.getTotalSize();
    const padTop = measuredRows.length > 0 ? measuredRows[0].start : 0;
    const padBottom =
      measuredRows.length > 0
        ? Math.max(0, totalHeight - measuredRows[measuredRows.length - 1].end)
        : Math.max(0, (visibleRowCount - rowIndices.length) * ESTIMATED_DIFF_ROW_HEIGHT);

    return (
      <table
        className="w-full text-left ed-t-mono"
        style={{ borderCollapse: "collapse" }}
      >
        <thead
          style={{
            position: "sticky",
            top: 0,
            background: "var(--surface)",
            borderBottom: "1px solid var(--separator)",
            color: "var(--text-secondary)",
            zIndex: "var(--z-content)",
          }}
        >
          <tr>
            <th style={{ ...cellStyle, width: 112 }}>{t("csColAction")}</th>
            <th style={{ ...cellStyle, width: 200 }}>{t("csColPrimaryKey")}</th>
            <th style={cellStyle}>{t("csColChanges")}</th>
          </tr>
        </thead>
        <tbody>
          {padTop > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={3} style={{ height: padTop, padding: 0, border: "none" }} />
            </tr>
          ) : null}

          {rowIndices.map((idx) => {
            if (idx < insertCount) {
              const row = dataDiff.inserts[idx];
              const entries = Object.entries(row);
              const hidden = entries.length - MAX_INSERT_COLUMNS;
              return (
                <tr
                  key={`ins-${idx}`}
                  data-index={idx}
                  ref={rowVirtualizer.measureElement}
                  style={{ background: "var(--diff-add-bg)" }}
                >
                  <td style={cellStyle}>
                    <Badge tone="success" mono>+ INSERT</Badge>
                  </td>
                  <td style={cellStyle}>
                    {pkCols.map((k) => `${k}=${formatCellValue(row[k], sourceEngine)}`).join(", ")}
                  </td>
                  <td style={cellStyle}>
                    <div className="flex flex-wrap" style={{ gap: "var(--space-1)" }}>
                      {entries.slice(0, MAX_INSERT_COLUMNS).map(([k, v]) => (
                        <span key={k}>
                          <span style={{ color: "var(--text-secondary)" }}>{k}: </span>
                          {formatCellValue(v, sourceEngine)}
                        </span>
                      ))}
                      {hidden > 0 ? (
                        <span style={{ color: "var(--text-secondary)" }}>
                          {t("csMoreColumns").replace("{count}", String(hidden))}
                        </span>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            }

            const updIdx = idx - insertCount;
            if (updIdx < updateCount) {
              const upd = dataDiff.updates[updIdx];
              return (
                <tr
                  key={`upd-${updIdx}`}
                  data-index={idx}
                  ref={rowVirtualizer.measureElement}
                  style={{ background: "var(--diff-change-bg)" }}
                >
                  <td style={cellStyle}>
                    <Badge tone="warning" mono>~ UPDATE</Badge>
                  </td>
                  <td style={cellStyle}>{pkText(upd.pk_values, upd.pk_value, sourceEngine)}</td>
                  <td style={cellStyle}>
                    <div className="flex flex-wrap" style={{ gap: "var(--space-2)" }}>
                      {Object.entries(upd.changed_columns).map(([col, newVal]) => (
                        <span key={col} className="inline-flex items-center" style={{ gap: "var(--space-1)" }}>
                          <b>{col}:</b>
                          <span style={{ color: "var(--destructive)", textDecoration: "line-through" }}>
                            {formatCellValue(upd.old_columns[col], sourceEngine)}
                          </span>
                          <span style={{ color: "var(--text-secondary)" }}>→</span>
                          <span style={{ color: "var(--success)", fontWeight: 600 }}>
                            {formatCellValue(newVal, sourceEngine)}
                          </span>
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            }

            const delIdx = idx - insertCount - updateCount;
            const delPk = dataDiff.deletes[delIdx];
            return (
              <tr
                key={`del-${delIdx}`}
                data-index={idx}
                ref={rowVirtualizer.measureElement}
                style={{ background: "var(--diff-del-bg)" }}
              >
                <td style={cellStyle}>
                  <Badge tone="destructive" mono>- DELETE</Badge>
                </td>
                <td style={cellStyle}>{pkText(dataDiff.delete_keys?.[delIdx], delPk, sourceEngine)}</td>
                <td style={cellStyle} />
              </tr>
            );
          })}

          {padBottom > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={3} style={{ height: padBottom, padding: 0, border: "none" }} />
            </tr>
          ) : null}
        </tbody>
      </table>
    );
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ gap: "var(--space-3)" }}>
      {selectedTable.diff_type === "EQUAL" && totalRowChanges > 0 ? (
        <Alert tone="info" compact>{t("csDataSchemaEqualNote")}</Alert>
      ) : null}

      <div className="flex flex-wrap items-center justify-between shrink-0" style={{ gap: "var(--space-3)" }}>
        <div className="flex flex-wrap items-center" style={{ gap: "var(--space-2)" }}>
          <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>
            {t("csTableDataTitle").replace("{tableName}", selectedTable.name)}
          </span>
          {pkCols.length > 0 ? (
            <Badge icon="key" mono>
              {t("csPkColumnsLabel").replace("{cols}", pkCols.join(", "))}
            </Badge>
          ) : null}
          {dataDiff && !dataLoading ? (
            <>
              <Badge tone="success">
                {t("csInsertsCount").replace("{count}", String(dataDiff.inserts.length))}
              </Badge>
              <Badge tone="warning">
                {t("csUpdatesCount").replace("{count}", String(dataDiff.updates.length))}
              </Badge>
              <Badge tone="destructive">
                {t("csDeletesCount").replace("{count}", String(deleteCount))}
              </Badge>
            </>
          ) : null}
        </div>
        <div className="flex items-center" style={{ gap: "var(--space-3)" }}>
          <SegmentedControl
            size="sm"
            label={t("csViewModeLabel")}
            value={viewMode}
            onChange={(v) => setViewMode(v as ViewMode)}
            options={[
              { value: "rows", label: t("csViewRows") },
              { value: "sql", label: t("csViewSql") },
            ]}
          />
          {dmlScript ? (
            <Button
              size="sm"
              icon={copied ? "check" : "copy"}
              onClick={() => onCopy(dmlScript)}
            >
              {copied ? t("csCopiedBtn") : t("csCopySqlBtn")}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center shrink-0" style={{ gap: "var(--space-3)" }}>
        <Switch
          checked={includeDeletes}
          onChange={onToggleIncludeDeletes}
          label={t("csIncludeDeletesLabel")}
        />
      </div>

      {includeDeletes && deleteCount > 0 ? (
        <Alert tone="warning" compact>
          {t("csDeletesWarnAlert").replace("{count}", String(deleteCount))}
        </Alert>
      ) : null}

      {dataDiff?.truncated ? (
        <Alert tone="warning" compact>{t("csTruncatedWarning")}</Alert>
      ) : null}

      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-auto"
        style={{
          border: "1px solid var(--separator)",
          borderRadius: "var(--radius-surface-compact)",
          background: "var(--surface)",
        }}
      >
        {renderBody()}
      </div>
    </div>
  );
}
