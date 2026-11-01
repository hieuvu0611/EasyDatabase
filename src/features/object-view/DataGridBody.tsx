import { useEffect, useMemo } from "react";
import { useVirtualizer, type Range } from "@tanstack/react-virtual";
import type { Row } from "../../shared/types";
import { useSettingsStore } from "../../stores/settingsStore";
import { systemFontPx, tableFontPx } from "../../shared/ui/applyFontSettings";
import { DataGridRow, renderedColumnCount, type GridRowHandlers, type GridRowLayout } from "./DataGridRow";
import { rowHeightPx } from "./gridLayout";
import { blockAlignedIndexes } from "./rowRange";
import { extractRowDeletionKey, getPrimaryKeyColumns } from "./rowIdentity";

const OVERSCAN_ROWS = 10;
const ROW_BLOCK = 10;
const rangeExtractor = (range: Range) => blockAlignedIndexes(range, ROW_BLOCK);

interface DataGridBodyProps {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  rows: Row[];
  /** Rows before this index come from the server; the rest are staged insertions. */
  serverRowCount: number;
  stagedDeletions: Set<unknown>;
  selectedRowIndices: Set<number>;
  selectedCell: { rowIndex: number; column: string } | null;
  layout: GridRowLayout;
  handlers: GridRowHandlers;
}

/**
 * Virtualized `<tbody>`. Owns the virtualizer so scroll-driven re-renders stay inside
 * this component instead of re-rendering the whole grid (toolbar, header, filter bar).
 */
export function DataGridBody({
  scrollRef,
  rows,
  serverRowCount,
  stagedDeletions,
  selectedRowIndices,
  selectedCell,
  layout,
  handlers,
}: DataGridBodyProps) {
  // Rows have a CSS-fixed height derived from the root font size, so the estimate is exact:
  // a wrong estimate makes content jump every time a row leaves the rendered window.
  const systemSize = useSettingsStore((s) => s.settings.system_font_size);
  const tableSize = useSettingsStore((s) => s.settings.table_font_size);
  const uiZoom = useSettingsStore((s) => s.settings.ui_zoom);
  const rowHeight = rowHeightPx(
    systemFontPx(systemSize, uiZoom),
    tableFontPx(tableSize, uiZoom)
  );
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: OVERSCAN_ROWS,
    rangeExtractor,
    // Default flushSync forces a synchronous React commit on every scroll event.
    useFlushSync: false,
  });

  // The virtualizer caches sizes; recompute them when the font setting changes the row height.
  useEffect(() => {
    rowVirtualizer.measure();
  }, [rowVirtualizer, rowHeight]);

  const items = rowVirtualizer.getVirtualItems();
  const colSpan = renderedColumnCount(layout);
  const topPad = items.length > 0 ? items[0].start : 0;
  const bottomPad = items.length > 0 ? rowVirtualizer.getTotalSize() - items[items.length - 1].end : 0;
  const { primaryKey, columnIndex, columnsByName } = layout;
  const primaryKeys = useMemo(
    () => getPrimaryKeyColumns(columnsByName.values(), primaryKey),
    [columnsByName, primaryKey],
  );

  return (
    <tbody>
      {topPad > 0 && (
        <tr>
          <td colSpan={colSpan} style={{ height: `${topPad}px`, padding: 0, border: 0 }} />
        </tr>
      )}
      {items.map((virtualRow) => {
        const i = virtualRow.index;
        const row = rows[i];
        if (!row) return null;
        const pkValue = extractRowDeletionKey(row, columnIndex, primaryKeys);
        return (
          <DataGridRow
            key={i}
            index={i}
            row={row}
            isNewRow={i >= serverRowCount}
            isDeleted={pkValue !== undefined && pkValue !== null && stagedDeletions.has(pkValue)}
            isRowSelected={selectedRowIndices.has(i)}
            selectedColumn={selectedCell?.rowIndex === i ? selectedCell.column : null}
            layout={layout}
            handlers={handlers}
          />
        );
      })}
      {bottomPad > 0 && (
        <tr>
          <td colSpan={colSpan} style={{ height: `${bottomPad}px`, padding: 0, border: 0 }} />
        </tr>
      )}
    </tbody>
  );
}
