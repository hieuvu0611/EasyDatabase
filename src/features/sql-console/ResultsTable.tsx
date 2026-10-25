import { useState, useEffect, useRef, useCallback, useMemo, memo } from "react";
import { IconButton, Pagination } from "../../shared/ds";
import { CellExpandModal } from "../../shared/ui/CellExpandModal";
import { useTranslation } from "../../hooks/useTranslation";
import type { QueryResult } from "../../shared/types";

export const DEFAULT_COL_WIDTH = 180;
export const MIN_COL_WIDTH = 60;
export const MAX_COL_WIDTH = 1200;
export const MAX_CELL_LEN = 80;
export const PAGE_SIZES = [50, 100, 250, 500];
export const DEFAULT_PAGE_SIZE = 100;

interface CellModal {
  column: string;
  value: string;
}

export interface ResultsTableProps {
  result: QueryResult;
}

export const ResultsTable = memo(function ResultsTable({ result }: ResultsTableProps) {
  const { t } = useTranslation();
  const [modal, setModal] = useState<CellModal | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});

  const tableRef = useRef<HTMLTableElement>(null);
  const resizingRef = useRef<{
    col: string;
    startX: number;
    startWidth: number;
    latestWidth: number;
    colEl: HTMLTableColElement | null;
    tableEl: HTMLTableElement | null;
    startTableWidth: number;
  } | null>(null);

  // Reset to page 1 if result changes
  useEffect(() => {
    setCurrentPage(1);
  }, [result]);

  const totalTableWidth = useMemo(() => {
    return result.columns.reduce((sum, c) => sum + (colWidths[c] ?? DEFAULT_COL_WIDTH), 0);
  }, [result.columns, colWidths]);

  const handleResizeStart = useCallback(
    (col: string, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const currentWidth = colWidths[col] ?? DEFAULT_COL_WIDTH;
      const colEl =
        Array.from(tableRef.current?.querySelectorAll("col") ?? []).find(
          (el) => el.getAttribute("data-col") === col
        ) ?? null;
      const tableEl = tableRef.current;
      const startTableWidth = totalTableWidth;
      const startX = e.clientX;

      resizingRef.current = {
        col,
        startX,
        startWidth: currentWidth,
        latestWidth: currentWidth,
        colEl,
        tableEl,
        startTableWidth,
      };

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const drag = resizingRef.current;
        if (!drag) return;
        const diff = moveEvent.clientX - drag.startX;
        const newWidth = Math.max(MIN_COL_WIDTH, Math.min(drag.startWidth + diff, MAX_COL_WIDTH));
        drag.latestWidth = newWidth;
        if (drag.colEl) drag.colEl.style.width = `${newWidth}px`;
        if (drag.tableEl) {
          drag.tableEl.style.width = `${drag.startTableWidth - drag.startWidth + newWidth}px`;
        }
      };

      const handleMouseUp = () => {
        if (resizingRef.current) {
          const { col: colName, latestWidth: finalWidth } = resizingRef.current;
          setColWidths((prev) => ({ ...prev, [colName]: finalWidth }));
        }
        resizingRef.current = null;
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
    },
    [colWidths, totalTableWidth]
  );

  const handleResetWidth = useCallback((col: string) => {
    setColWidths((prev) => {
      if (!(col in prev)) return prev;
      const next = { ...prev };
      delete next[col];
      return next;
    });
  }, []);

  const renderCell = (col: string, raw: unknown) => {
    if (raw === null || raw === undefined) return <span className="text-faint italic">∅</span>;
    const str = typeof raw === "object" ? JSON.stringify(raw) : String(raw);
    if (str.length <= MAX_CELL_LEN) return <span className="block truncate whitespace-nowrap">{str}</span>;
    return (
      <span className="flex items-center gap-1 min-w-0">
        <span className="flex-1 truncate whitespace-nowrap min-w-0">{str.slice(0, MAX_CELL_LEN)}…</span>
        <IconButton
          size="sm"
          icon="maximize"
          label={t("viewFullValue")}
          onClick={() => setModal({ column: col, value: str })}
        />
      </span>
    );
  };

  const totalRows = result.rows.length;
  const totalPages = Math.ceil(totalRows / pageSize);
  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalRows);
  const paginatedRows = result.rows.slice(startIndex, endIndex);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {modal && <CellExpandModal column={modal.column} value={modal.value} onClose={() => setModal(null)} />}

      {/* Table Area (Scrollable) */}
      <div className="flex-1 overflow-auto min-h-0">
        <table
          ref={tableRef}
          className="text-left border-collapse table-fixed shrink-0"
          style={{ width: totalTableWidth, minWidth: "100%" }}
        >
          <colgroup>
            {result.columns.map((c) => (
              <col key={c} data-col={c} style={{ width: colWidths[c] ?? DEFAULT_COL_WIDTH }} />
            ))}
          </colgroup>
          <thead className="sticky top-0 bg-surface shadow-sm z-10">
            <tr className="border-b border-border">
              {result.columns.map((c, ci) => (
                <th
                  key={ci}
                  style={{ width: colWidths[c] ?? DEFAULT_COL_WIDTH }}
                  className="relative px-3 py-2 whitespace-nowrap select-none group border-r border-border/30 last:border-r-0"
                >
                  <div className="flex items-center justify-between pr-2 truncate">
                    <span className="text-table font-semibold text-muted truncate" title={c}>
                      {c}
                    </span>
                  </div>
                  {/* Column Resizer Handle */}
                  <div
                    draggable={false}
                    onMouseDown={(e) => handleResizeStart(c, e)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      handleResetWidth(c);
                    }}
                    className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-accent/80 active:bg-accent transition-colors z-20 group-hover:bg-border/60"
                    title={t("columnResizeTooltip")}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {paginatedRows.map((row, i) => (
              <tr key={i} className={`border-b border-border/60 hover:bg-hover ${i % 2 === 1 ? "bg-surface/40" : ""}`}>
                {result.columns.map((c, ci) => (
                  <td
                    key={ci}
                    className="px-3 py-1.5 text-table font-mono text-fg/90 overflow-hidden border-r border-border/20 last:border-r-0"
                  >
                    <div className="w-full overflow-hidden">{renderCell(c, row[ci])}</div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination: only when there is more than one page (or the user changed page size) */}
      {(totalPages > 1 || pageSize !== DEFAULT_PAGE_SIZE) && (
        <Pagination
          page={currentPage}
          pageSize={pageSize}
          total={totalRows}
          pageSizes={PAGE_SIZES}
          onPageChange={setCurrentPage}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setCurrentPage(1);
          }}
        />
      )}
    </div>
  );
});
