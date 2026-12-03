import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { Checkbox } from "../../shared/ds";
import { CellExpandModal } from "../../shared/ui/CellExpandModal";
import { ColumnManagerModal } from "./ColumnManagerModal";
import { useTranslation } from "../../hooks/useTranslation";
import { GridEmptyState } from "./GridEmptyState";
import { DataGridBody } from "./DataGridBody";
import { DataGridHeaderCell } from "./DataGridHeaderCell";
import { DataGridToolbar } from "./DataGridToolbar";
import { ChangesBar, PanelPager } from "./DataGridFooter";
import { GridCellContextMenu, type CellMenuTarget } from "./GridCellContextMenu";
import { useGridRowActions } from "./useGridRowActions";
import { useAskAgentAboutSelection } from "./useAskAgentAboutSelection";
import { SpacerCell, type GridRowHandlers, type GridRowLayout } from "./DataGridRow";
import { useColumnWindow } from "./columnWindow";
import { CHECKBOX_COL_WIDTH, DEFAULT_COL_WIDTH, MAX_COL_WIDTH, MIN_COL_WIDTH } from "./gridLayout";
import { useDataGridStore } from "./dataGridStore";
import { useToast } from "../../shared/ds";
import type { QueryResult, ColumnInfo, ForeignKeyInfo, Row } from "../../shared/types";
import { buildColumnIndex, cellByName, rowToObject, objectToRow, uniqueColumnKeys } from "../../shared/resultSet";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { buildCellFilter } from "./filter/filterUtils";
import {
  getSavedColumnOrder,
  saveColumnOrder,
  resetColumnOrder,
  reorderColumns,
  getPinnedColumns,
  togglePinnedColumn,
  getColumnColors,
  setColumnColor,
  resetPinnedAndColors,
} from "./columnOrderStore";
import type { FkOptions } from "./useDataGridData";

// Shared, never-mutated fallbacks. A fresh `[]` / `new Map()` per render breaks
// memo(DataGridCell) and every useMemo/useCallback that lists these as deps.
const EMPTY_COL_WIDTHS: ReadonlyMap<string, number> = new Map();
const EMPTY_HIDDEN_COLUMNS: ReadonlySet<string> = new Set();
/**
 * While dragging a resize, commit the width to the store every this many px so the column
 * window re-evaluates: shrinking a wide column otherwise pulls unrendered columns into view.
 * Must stay below the column window's minimum margin (half its 600px overscan).
 */
const RESIZE_LIVE_COMMIT_PX = 200;

export interface DataGridProps {
  result: QueryResult;
  object: OpenObject;
  columns: ColumnInfo[];
  primaryKey: string | null;
  foreignKeys: ForeignKeyInfo[];
  fkOptions: FkOptions;
  totalRows: number | null;
  page: number;
  onPageChange: (p: number) => void;
  onRefresh: () => void;
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  sortColumn: string | null;
  sortDirection: "ASC" | "DESC" | null;
  onSortToggle: (column: string) => void;
  filterText: string;
  orderBy?: string;
  isFilterPaused: boolean;
  filterError: string | null;
  onApplyFilter: (customFilter?: string, customOrder?: string) => void;
  onOrderByChange?: (orderBy: string) => void;
  onTogglePauseFilter: () => void;
  onClearFilter: () => void;
  isSaving: boolean;
  isFetching: boolean;
  autoReload: boolean;
  autoReloadInterval: number;
  onAutoReloadToggle: (v: boolean) => void;
  onAutoReloadIntervalChange: (v: number) => void;
  onFkClick: (column: string, value: unknown) => void;
  onSaveBatch: () => void;
}

export function DataGrid({
  result,
  object,
  columns,
  primaryKey,
  foreignKeys,
  fkOptions,
  totalRows,
  page,
  onPageChange,
  onRefresh,
  pageSize,
  onPageSizeChange,
  sortColumn,
  sortDirection,
  onSortToggle,
  filterText,
  orderBy = "",
  isFilterPaused,
  filterError,
  onApplyFilter,
  onOrderByChange,
  onTogglePauseFilter,
  onClearFilter,
  isSaving,
  isFetching,
  autoReload,
  autoReloadInterval,
  onAutoReloadToggle,
  onAutoReloadIntervalChange,
  onFkClick,
  onSaveBatch,
}: DataGridProps) {
  const isMongo = object.engine === "mongodb";
  const { toast } = useToast();
  const { t } = useTranslation();
  const {
    toggleColumn,
    hiddenColumns,
    showAllColumns,
    hideAllColumns,
    stagedInsertions,
    stagedDeletions,
    dirtyCells,
    clearAllDirtyCells,
    clearStagedInsertions,
    clearStagedDeletions,
    selectedCell,
    setSelectedCell,
    selectedRowIndices,
    setSelectedRowIndices,
    toggleRowSelection,
    clearRowSelection,
    columnWidths,
    setColumnWidth,
  } = useDataGridStore(
    useShallow((s) => ({
      toggleColumn: s.toggleColumn,
      hiddenColumns: s.hiddenColumns,
      showAllColumns: s.showAllColumns,
      hideAllColumns: s.hideAllColumns,
      stagedInsertions: s.stagedInsertions,
      stagedDeletions: s.stagedDeletions,
      dirtyCells: s.dirtyCells,
      clearAllDirtyCells: s.clearAllDirtyCells,
      clearStagedInsertions: s.clearStagedInsertions,
      clearStagedDeletions: s.clearStagedDeletions,
      selectedCell: s.selectedCell,
      setSelectedCell: s.setSelectedCell,
      selectedRowIndices: s.selectedRowIndices,
      setSelectedRowIndices: s.setSelectedRowIndices,
      toggleRowSelection: s.toggleRowSelection,
      clearRowSelection: s.clearRowSelection,
      columnWidths: s.columnWidths,
      setColumnWidth: s.setColumnWidth,
    }))
  );

  const [showColumnManager, setShowColumnManager] = useState(false);
  const lastSelectedIndexRef = useRef<number | null>(null);

  const tableContainerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const colWidths = columnWidths.get(object.id) ?? EMPTY_COL_WIDTHS;

  const [contextMenu, setContextMenu] = useState<CellMenuTarget | null>(null);

  const [expandedCell, setExpandedCell] = useState<{
    column: string;
    value: unknown;
  } | null>(null);

  const hidden = hiddenColumns.get(object.id) ?? EMPTY_HIDDEN_COLUMNS;
  const toggleCol = useCallback(
    (col: string) => toggleColumn(object.id, col),
    [object.id, toggleColumn]
  );

  const [orderedColumns, setOrderedColumns] = useState<string[]>([]);
  const [draggingCol, setDraggingCol] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [pinnedColumns, setPinnedColumns] = useState<string[]>([]);
  const [columnColors, setColumnColors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (result && result.columns.length > 0) {
      const validated = getSavedColumnOrder(object.connId, object.table, result.columns);
      setOrderedColumns(validated);
      const pinned = getPinnedColumns(object.connId, object.table, result.columns);
      setPinnedColumns(pinned);
      const colors = getColumnColors(object.connId, object.table, result.columns);
      setColumnColors(colors);
    }
  }, [result, object.connId, object.table]);

  const visibleCols = useMemo(() => {
    const baseCols = orderedColumns.length > 0
      ? orderedColumns.filter((c) => !hidden.has(c))
      : result
      ? result.columns.filter((c) => !hidden.has(c))
      : [];

    const pinnedSet = new Set(pinnedColumns);
    const pinned = baseCols.filter((c) => pinnedSet.has(c));
    const unpinned = baseCols.filter((c) => !pinnedSet.has(c));
    return [...pinned, ...unpinned];
  }, [orderedColumns, result, hidden, pinnedColumns]);

  // Compute sticky offsets for pinned columns. Keyed on pinned widths only, so resizing an
  // unpinned column keeps this Map's identity and memoized rows skip re-rendering.
  const pinnedWidthsKey = visibleCols
    .filter((c) => pinnedColumns.includes(c))
    .map((c) => colWidths.get(c) ?? DEFAULT_COL_WIDTH)
    .join(",");
  const stickyLeftOffsets = useMemo(() => {
    const widths = pinnedWidthsKey ? pinnedWidthsKey.split(",").map(Number) : [];
    const map = new Map<string, number>();
    let currentLeft = CHECKBOX_COL_WIDTH;
    visibleCols
      .filter((c) => pinnedColumns.includes(c))
      .forEach((c, idx) => {
        map.set(c, currentLeft);
        currentLeft += widths[idx];
      });
    return map;
  }, [visibleCols, pinnedColumns, pinnedWidthsKey]);

  const lastPinnedCol = useMemo(() => {
    const pinned = visibleCols.filter((c) => pinnedColumns.includes(c));
    return pinned.length > 0 ? pinned[pinned.length - 1] : null;
  }, [visibleCols, pinnedColumns]);

  // `table-layout: fixed` needs an explicit table width.
  const tableWidth = useMemo(
    () => visibleCols.reduce((sum, c) => sum + (colWidths.get(c) ?? DEFAULT_COL_WIDTH), CHECKBOX_COL_WIDTH),
    [visibleCols, colWidths]
  );

  // Pinned columns are always rendered (sticky); only the unpinned ones are virtualized horizontally.
  const pinnedCols = useMemo(() => visibleCols.filter((c) => pinnedColumns.includes(c)), [visibleCols, pinnedColumns]);
  const unpinnedCols = useMemo(() => visibleCols.filter((c) => !pinnedColumns.includes(c)), [visibleCols, pinnedColumns]);
  const unpinnedWidths = useMemo(
    () => unpinnedCols.map((c) => colWidths.get(c) ?? DEFAULT_COL_WIDTH),
    [unpinnedCols, colWidths]
  );
  const pinnedTotalWidth = pinnedCols.reduce((sum, c) => sum + (colWidths.get(c) ?? DEFAULT_COL_WIDTH), 0);
  const { windowCols, padLeft, padRight } = useColumnWindow(
    tableContainerRef,
    unpinnedCols,
    unpinnedWidths,
    CHECKBOX_COL_WIDTH + pinnedTotalWidth
  );

  const resizingRef = useRef<{
    column: string;
    startX: number;
    startWidth: number;
    latestWidth: number;
    committedWidth: number;
    colEl: HTMLTableColElement | null;
    startTableWidth: number;
  } | null>(null);

  const handleResizeStart = useCallback(
    (col: string, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const currentWidth = colWidths.get(col) ?? DEFAULT_COL_WIDTH;
      const colEl =
        Array.from(tableRef.current?.querySelectorAll("col") ?? []).find((el) => el.dataset.col === col) ?? null;
      resizingRef.current = {
        column: col,
        startX: e.clientX,
        startWidth: currentWidth,
        latestWidth: currentWidth,
        committedWidth: currentWidth,
        colEl,
        startTableWidth: tableWidth,
      };

      // Mutate only the <col> and <table> widths while dragging: with `table-layout: fixed`
      // that restyles two elements instead of the whole grid. React renders on mouseup, plus
      // once per RESIZE_LIVE_COMMIT_PX so the column window keeps up with large changes.
      const handleMouseMove = (moveEvent: MouseEvent) => {
        const drag = resizingRef.current;
        if (!drag) return;
        const diff = moveEvent.clientX - drag.startX;
        const newWidth = Math.max(MIN_COL_WIDTH, Math.min(drag.startWidth + diff, MAX_COL_WIDTH));
        drag.latestWidth = newWidth;
        if (drag.colEl) drag.colEl.style.width = `${newWidth}px`;
        if (tableRef.current) tableRef.current.style.width = `${drag.startTableWidth - drag.startWidth + newWidth}px`;
        if (Math.abs(newWidth - drag.committedWidth) >= RESIZE_LIVE_COMMIT_PX) {
          drag.committedWidth = newWidth;
          setColumnWidth(object.id, drag.column, newWidth);
        }
      };

      const handleMouseUp = () => {
        if (resizingRef.current) {
          const { column, latestWidth } = resizingRef.current;
          setColumnWidth(object.id, column, latestWidth);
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
    [colWidths, tableWidth, object.id, setColumnWidth]
  );

  const handleTogglePin = useCallback((col: string) => {
    const res = togglePinnedColumn(object.connId, object.table, col, result?.columns ?? []);
    if (res.error === "LIMIT_REACHED") {
      toast(t("pinLimitReached"), "info");
    } else {
      setPinnedColumns(res.pinned);
    }
  }, [object.connId, object.table, result?.columns, toast, t]);

  const handleSetColor = useCallback((col: string, color: string | null) => {
    const next = setColumnColor(object.connId, object.table, col, color, result?.columns ?? []);
    setColumnColors(next);
  }, [object.connId, object.table, result?.columns]);

  const handleCellClick = useCallback((rowIndex: number, colName: string) => {
    setSelectedCell(rowIndex, colName);
  }, [setSelectedCell]);

  // Build a map of column name -> FK info for quick lookup
  const fkMap = useMemo(() => {
    const map = new Map<string, ForeignKeyInfo>();
    for (const fk of foreignKeys) {
      const fkColumns = fk.columns.split(",").map((c) => c.trim());
      for (const col of fkColumns) {
        map.set(col, fk);
      }
    }
    return map;
  }, [foreignKeys]);

  const columnIndex = useMemo(
    () => (result ? buildColumnIndex(result.columns) : new Map<string, number>()),
    [result]
  );

  const allRows = useMemo(() => {
    if (!result) return [];
    if (stagedInsertions.length === 0) return result.rows;
    const inserted = stagedInsertions.map((ins) => objectToRow(result.columns, ins));
    return [...result.rows, ...inserted];
  }, [result, stagedInsertions]);

  const columnsByName = useMemo(
    () => new Map(columns.map((c) => [c.name, c])),
    [columns]
  );

  const rowLayout = useMemo<GridRowLayout>(
    () => ({
      pinnedCols,
      windowCols,
      columnsByName,
      columnIndex,
      primaryKey,
      stickyLeftOffsets,
      lastPinnedCol,
      columnColors,
      fkMap,
      fkOptions,
    }),
    [pinnedCols, windowCols, columnsByName, columnIndex, primaryKey, stickyLeftOffsets, lastPinnedCol, columnColors, fkMap, fkOptions]
  );

  const hasChanges = dirtyCells.size > 0 || stagedInsertions.length > 0 || stagedDeletions.size > 0;
  const isAllSelected = allRows.length > 0 && selectedRowIndices.size === allRows.length;

  // Latest values for the Cmd+C handler so the window listener is registered once.
  const copyShortcutRef = useRef({ allRows, selectedCell, columnIndex, t, toast });
  useEffect(() => {
    copyShortcutRef.current = { allRows, selectedCell, columnIndex, t, toast };
  }, [allRows, selectedCell, columnIndex, t, toast]);

  // Global shortcut: Cmd+C / Ctrl+C copies selected cell value
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) {
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "c") return;

      const selection = window.getSelection()?.toString();
      if (selection && selection.length > 0) return;

      const { allRows: rows, selectedCell: cell, columnIndex: colIdx, t: translate, toast: showToast } = copyShortcutRef.current;
      if (!cell) return;
      const row = rows[cell.rowIndex];
      if (!row) return;

      const val = cellByName(row, colIdx, cell.column);
      const text =
        val === null || val === undefined
          ? "NULL"
          : typeof val === "object"
          ? JSON.stringify(val, null, 2)
          : String(val);
      navigator.clipboard.writeText(text);
      showToast(translate("copyCellSuccess"), "success");
      e.preventDefault();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleCopySelectedCellValue = () => {
    if (!contextMenu) return;
    const val = contextMenu.value;
    const text =
      val === null || val === undefined
        ? "NULL"
        : typeof val === "object"
        ? JSON.stringify(val, null, 2)
        : String(val);
    navigator.clipboard.writeText(text);
    toast(t("copyCellSuccess"), "success");
    setContextMenu(null);
  };

  const handleCopyRowAsJson = () => {
    if (!contextMenu) return;
    navigator.clipboard.writeText(JSON.stringify(contextMenu.row, null, 2));
    toast(t("copyRowSuccess"), "success");
    setContextMenu(null);
  };

  const handleCopyColumnName = () => {
    if (!contextMenu) return;
    navigator.clipboard.writeText(contextMenu.column);
    toast(t("copyColumnSuccess"), "success");
    setContextMenu(null);
  };

  const handleFilterByValue = (mode: "replace" | "and" | "exclude" = "replace") => {
    if (!contextMenu) return;
    const val = contextMenu.value;
    const col = contextMenu.column;
    if (isMongo) {
      if (mode === "exclude") {
        onApplyFilter(JSON.stringify({ [col]: { $ne: val } }));
      } else {
        onApplyFilter(JSON.stringify({ [col]: val }));
      }
    } else {
      const nextFilter = buildCellFilter(col, val, mode, filterText, object.engine);
      onApplyFilter(nextFilter);
    }
    setContextMenu(null);
  };

  const handleExpandValue = () => {
    if (!contextMenu) return;
    setExpandedCell({ column: contextMenu.column, value: contextMenu.value });
    setContextMenu(null);
  };

  const handleHeaderCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedRowIndices(new Set(allRows.map((_, idx) => idx)));
    } else {
      clearRowSelection();
    }
  };

  // Latest selection for the checkbox handler, so the callback stays stable for memoized rows.
  const selectedRowIndicesRef = useRef(selectedRowIndices);
  useEffect(() => {
    selectedRowIndicesRef.current = selectedRowIndices;
  }, [selectedRowIndices]);

  const handleCheckboxClick = useCallback((e: React.MouseEvent, index: number) => {
    e.stopPropagation();
    const lastSelectedIndex = lastSelectedIndexRef.current;
    if (e.shiftKey && lastSelectedIndex !== null) {
      const current = selectedRowIndicesRef.current;
      const start = Math.min(lastSelectedIndex, index);
      const end = Math.max(lastSelectedIndex, index);
      const newIndices = new Set(current);
      const adding = !current.has(index);

      for (let idx = start; idx <= end; idx++) {
        if (adding) {
          newIndices.add(idx);
        } else {
          newIndices.delete(idx);
        }
      }
      setSelectedRowIndices(newIndices);
    } else {
      toggleRowSelection(index);
      lastSelectedIndexRef.current = index;
    }
  }, [setSelectedRowIndices, toggleRowSelection]);

  const resultColumns = result.columns;
  const handleCellContextMenu = useCallback(
    (e: React.MouseEvent, rowIndex: number, column: string, row: Row) => {
      e.preventDefault();
      e.stopPropagation();
      handleCellClick(rowIndex, column);
      setContextMenu({
        x: Math.max(8, Math.min(e.clientX, window.innerWidth - 240)),
        y: Math.max(8, Math.min(e.clientY, window.innerHeight - 360)),
        rowIndex,
        column,
        value: cellByName(row, columnIndex, column),
        row: rowToObject(uniqueColumnKeys(resultColumns), row),
      });
    },
    [handleCellClick, columnIndex, resultColumns]
  );

  const rowHandlers = useMemo<GridRowHandlers>(
    () => ({
      onCellClick: handleCellClick,
      onCellContextMenu: handleCellContextMenu,
      onCheckboxClick: handleCheckboxClick,
      onFkClick,
    }),
    [handleCellClick, handleCellContextMenu, handleCheckboxClick, onFkClick]
  );


  const rowActions = useGridRowActions({ result, allRows, primaryKey, columns, columnIndex });
  const askAgent = useAskAgentAboutSelection({ object, allRows, primaryKey, columnIndex, filterText, orderBy });

  const renderCol = (c: string) => (
    <col key={c} data-col={c} style={{ width: colWidths.get(c) ?? DEFAULT_COL_WIDTH }} />
  );

  const handleHeaderDragStart = useCallback((col: string, e: React.DragEvent) => {
    e.dataTransfer.setData("text/plain", col);
    e.dataTransfer.effectAllowed = "move";
    setDraggingCol(col);
  }, []);
  const handleHeaderDragEnd = useCallback(() => {
    setDraggingCol(null);
    setDragOverCol(null);
  }, []);
  const handleHeaderDragOver = useCallback((col: string, e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverCol((prev) => (prev === col ? prev : col));
  }, []);
  const handleHeaderDragLeave = useCallback((col: string, e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDragOverCol((prev) => (prev === col ? null : prev));
    }
  }, []);
  const handleHeaderDrop = (col: string, e: React.DragEvent) => {
    e.preventDefault();
    const source = e.dataTransfer.getData("text/plain") || draggingCol;
    if (source && source !== col) {
      const baseOrder = orderedColumns.length > 0 ? orderedColumns : result.columns;
      const newOrder = reorderColumns(baseOrder, source, col);
      setOrderedColumns(newOrder);
      saveColumnOrder(object.connId, object.table, newOrder);
    }
    setDraggingCol(null);
    setDragOverCol(null);
  };
  const handleResetWidth = useCallback(
    (col: string) => setColumnWidth(object.id, col, DEFAULT_COL_WIDTH),
    [object.id, setColumnWidth]
  );

  const renderHeaderCell = (c: string) => (
    <DataGridHeaderCell
      key={c}
      column={c}
      isDragging={draggingCol === c}
      isDragOver={dragOverCol === c}
      isSticky={stickyLeftOffsets.has(c)}
      stickyLeft={stickyLeftOffsets.get(c) ?? 0}
      isLastPinned={lastPinnedCol === c}
      colorId={columnColors[c]}
      sortDirection={sortColumn === c ? sortDirection : null}
      onSortToggle={onSortToggle}
      onDragStart={handleHeaderDragStart}
      onDragEnd={handleHeaderDragEnd}
      onDragOver={handleHeaderDragOver}
      onDragLeave={handleHeaderDragLeave}
      onDrop={handleHeaderDrop}
      onResizeStart={handleResizeStart}
      onResetWidth={handleResetWidth}
    />
  );

  const cellMenuActions = {
    copyValue: handleCopySelectedCellValue,
    copyRowJson: handleCopyRowAsJson,
    copyColumn: handleCopyColumnName,
    filter: handleFilterByValue,
    expand: handleExpandValue,
    deleteRow: () => {
      rowActions.deleteSelected();
      setContextMenu(null);
    },
    canDeleteRow: rowActions.canDelete,
  };

  const activeObjectId = useWorkspaceStore((s) => s.activeObjectId);
  useEffect(() => {
    if (activeObjectId !== object.id) {
      setShowColumnManager(false);
      setExpandedCell(null);
      setContextMenu(null);
    }
  }, [activeObjectId, object.id]);

  return (
    <>
      <DataGridToolbar
        object={object}
        columns={columns}
        filterText={filterText}
        orderBy={orderBy}
        isFilterPaused={isFilterPaused}
        filterError={filterError}
        onApplyFilter={onApplyFilter}
        onOrderByChange={onOrderByChange}
        onTogglePauseFilter={onTogglePauseFilter}
        onClearFilter={onClearFilter}
        onRefresh={onRefresh}
        isBusy={isFetching || isSaving}
        hasChanges={hasChanges}
        visibleColumnCount={visibleCols.length}
        totalColumnCount={result.columns.length}
        onManageColumns={() => setShowColumnManager(true)}
        autoReload={autoReload}
        autoReloadInterval={autoReloadInterval}
        onAutoReloadToggle={onAutoReloadToggle}
        onAutoReloadIntervalChange={onAutoReloadIntervalChange}
        rowActions={{ ...rowActions, canCopy: rowActions.canCopy }}
        askAgent={askAgent}
      />

      {/* Keep sticky headers/cells below the toolbar's autocomplete and history. */}
      <div ref={tableContainerRef} className="isolate flex-1 overflow-auto flex flex-col">
        {visibleCols.length > 0 && (
        <table ref={tableRef} className="table-fixed shrink-0 text-left border-separate border-spacing-0 ed-grid-table" style={{ width: tableWidth }}>
          <colgroup>
            <col style={{ width: CHECKBOX_COL_WIDTH }} />
            {pinnedCols.map(renderCol)}
            <col style={{ width: padLeft }} />
            {windowCols.map(renderCol)}
            <col style={{ width: padRight }} />
          </colgroup>
          {/* z-40: thead is a stacking context, so it must sit above the body's sticky cells (z 20/25). */}
          <thead className="sticky top-0 bg-[var(--surface)] shadow-sm z-40">
            <tr>
              <th
                style={{ position: "sticky", left: 0, zIndex: 35, width: CHECKBOX_COL_WIDTH, minWidth: CHECKBOX_COL_WIDTH }}
                className="p-0 shrink-0 select-none bg-[var(--surface)] border-r border-b border-separator"
              >
                <div className="flex items-center justify-center w-full h-8">
                  <Checkbox
                    checked={isAllSelected}
                    onChange={handleHeaderCheckboxChange}
                    aria-label={t("gridSelectAllRows")}
                  />
                </div>
              </th>
              {pinnedCols.map(renderHeaderCell)}
              <SpacerCell as="th" />
              {windowCols.map(renderHeaderCell)}
              <SpacerCell as="th" />
            </tr>
          </thead>
          {allRows.length > 0 && (
            <DataGridBody
              scrollRef={tableContainerRef}
              rows={allRows}
              serverRowCount={result.rows.length}
              stagedDeletions={stagedDeletions}
              selectedRowIndices={selectedRowIndices}
              selectedCell={selectedCell}
              layout={rowLayout}
              handlers={rowHandlers}
            />
          )}
        </table>
        )}
        {allRows.length === 0 && <GridEmptyState isMongo={isMongo} onAddRow={rowActions.addRow} />}
      </div>

      {hasChanges && (
        <ChangesBar
          inserted={stagedInsertions.length}
          modified={dirtyCells.size}
          deleted={stagedDeletions.size}
          isSaving={isSaving}
          onSave={onSaveBatch}
          onRevert={() => {
            clearAllDirtyCells();
            clearStagedInsertions();
            clearStagedDeletions();
          }}
        />
      )}

      <PanelPager
        page={page}
        pageSize={pageSize}
        total={totalRows}
        shownRows={result.rows.length}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />

      {contextMenu && (
        <GridCellContextMenu
          target={contextMenu}
          hasFilter={filterText.trim().length > 0}
          actions={cellMenuActions}
          onClose={() => setContextMenu(null)}
        />
      )}

      {expandedCell && (
        <CellExpandModal column={expandedCell.column} value={expandedCell.value} onClose={() => setExpandedCell(null)} />
      )}

      {showColumnManager && (
        <ColumnManagerModal
          isOpen={showColumnManager}
          onClose={() => setShowColumnManager(false)}
          connId={object.connId}
          table={object.table}
          columns={columns}
          orderedColumns={orderedColumns.length > 0 ? orderedColumns : result.columns}
          hiddenColumns={hidden}
          primaryKey={primaryKey}
          foreignKeys={foreignKeys}
          pinnedColumns={pinnedColumns}
          columnColors={columnColors}
          onSaveOrder={(newOrder) => {
            setOrderedColumns(newOrder);
            saveColumnOrder(object.connId, object.table, newOrder);
          }}
          onToggleColumn={(col) => toggleCol(col)}
          onTogglePin={handleTogglePin}
          onSetColor={handleSetColor}
          onShowAll={() => showAllColumns(object.id)}
          onHideAll={() => hideAllColumns(object.id, result.columns, primaryKey ? [primaryKey] : [])}
          onResetOrder={() => {
            resetColumnOrder(object.connId, object.table);
            resetPinnedAndColors(object.connId, object.table);
            setOrderedColumns(result.columns);
            setPinnedColumns([]);
            setColumnColors({});
            showAllColumns(object.id);
            toast(t("resetToDefault"), "success");
          }}
        />
      )}
    </>
  );
}
