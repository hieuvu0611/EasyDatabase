import { memo } from "react";
import { Checkbox } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { ColumnInfo, ForeignKeyInfo, Row } from "../../shared/types";
import { cellByName, type ColumnIndex } from "../../shared/resultSet";
import { COLUMN_COLORS } from "./columnOrderStore";
import { DataGridCell } from "./DataGridCell";

const EMPTY_FK_OPTIONS: { value: string; label: string }[] = [];

/** Column-level data shared by every row; memoized once per grid so rows can bail out of re-renders. */
export interface GridRowLayout {
  /** Always rendered (sticky), right after the checkbox column. */
  pinnedCols: string[];
  /** The horizontally virtualized slice of unpinned columns, between the two spacer cells. */
  windowCols: string[];
  columnsByName: Map<string, ColumnInfo>;
  columnIndex: ColumnIndex;
  primaryKey: string | null;
  stickyLeftOffsets: Map<string, number>;
  lastPinnedCol: string | null;
  columnColors: Record<string, string>;
  fkMap: Map<string, ForeignKeyInfo>;
  fkOptions: Map<string, { value: string; label: string }[]>;
}

/** Checkbox + pinned + left spacer + window + right spacer — must match the table's <colgroup>. */
export function renderedColumnCount(layout: Pick<GridRowLayout, "pinnedCols" | "windowCols">): number {
  return layout.pinnedCols.length + layout.windowCols.length + 3;
}

/** Stands in for the unrendered columns on one side; its width comes from the <colgroup>. */
export function SpacerCell({ as: Tag = "td" }: { as?: "td" | "th" }) {
  return <Tag aria-hidden className="p-0 border-0" />;
}

export interface GridRowHandlers {
  onCellClick: (rowIndex: number, column: string) => void;
  onCellContextMenu: (e: React.MouseEvent, rowIndex: number, column: string, row: Row) => void;
  onCheckboxClick: (e: React.MouseEvent, rowIndex: number) => void;
  onFkClick: (column: string, value: unknown) => void;
}

interface DataGridRowProps {
  index: number;
  row: Row;
  isNewRow: boolean;
  isDeleted: boolean;
  isRowSelected: boolean;
  /** Column of the selected cell when it is in this row, else null — keeps other rows' props stable. */
  selectedColumn: string | null;
  layout: GridRowLayout;
  handlers: GridRowHandlers;
}

function rowStateBg(isDeleted: boolean, isRowSelected: boolean, isNewRow: boolean, deleted: string, selected: string, added: string): string {
  if (isDeleted) return deleted;
  if (isRowSelected) return selected;
  if (isNewRow) return added;
  return "bg-surface";
}

export const DataGridRow = memo(function DataGridRow({
  index: i,
  row,
  isNewRow,
  isDeleted,
  isRowSelected,
  selectedColumn,
  layout,
  handlers,
}: DataGridRowProps) {
  const { t } = useTranslation();
  const { pinnedCols, windowCols, columnsByName, columnIndex, primaryKey, stickyLeftOffsets, lastPinnedCol, columnColors, fkMap, fkOptions } = layout;
  const hasTablePrimaryKey =
    Boolean(primaryKey) || Array.from(columnsByName.values()).some((col) => col.is_pk);

  let rowClass = "border-b border-border/60 hover:bg-hover";
  if (isDeleted) {
    rowClass += " bg-danger/10 text-danger/60 line-through opacity-70";
  } else if (isRowSelected) {
    rowClass += " bg-accent/10";
  } else if (isNewRow) {
    rowClass += " bg-ok/10";
  } else if (i % 2 === 1) {
    rowClass += " bg-surface/40";
  }

  const renderCell = (c: string) => {
    const isSticky = stickyLeftOffsets.has(c);
    const assignedColor = columnColors[c];
    const colorDef = assignedColor ? COLUMN_COLORS.find((def) => def.id === assignedColor) : null;
    const stickyBg = isSticky ? rowStateBg(isDeleted, isRowSelected, isNewRow, "bg-danger/10", "bg-accent/15", "bg-ok/10") : "";
    const isForeignKey = fkMap.has(c);

    return (
      <td
        key={c}
        // Widths come from the table's <colgroup>; per-cell widths would make a resize restyle every cell.
        style={isSticky ? { position: "sticky", left: stickyLeftOffsets.get(c) ?? 0, zIndex: 20 } : undefined}
        onClick={() => handlers.onCellClick(i, c)}
        onContextMenu={(e) => handlers.onCellContextMenu(e, i, c, row)}
        className={`px-3 py-0.5 text-table font-mono text-fg/90 select-text ${stickyBg} ${
          lastPinnedCol === c
            ? "border-r-2 border-r-accent/70 shadow-[3px_0_6px_-2px_var(--separator)]"
            : isSticky
            ? "border-r border-border/40"
            : "border-r border-border/10"
        } ${colorDef ? `${colorDef.cellBgClass} ${colorDef.cellBorderClass}` : ""} ${
          selectedColumn === c ? "outline outline-1 -outline-offset-1 outline-accent bg-accent/5" : ""
        }`}
      >
        <div className="w-full overflow-hidden">
          <DataGridCell
            column={c}
            rowIndex={i}
            value={cellByName(row, columnIndex, c)}
            isPrimaryKey={!isNewRow && Boolean(columnsByName.get(c)?.is_pk || c === primaryKey)}
            canEdit={isNewRow || hasTablePrimaryKey}
            isForeignKey={isForeignKey}
            foreignKeyOptions={isForeignKey ? fkOptions.get(c) ?? EMPTY_FK_OPTIONS : EMPTY_FK_OPTIONS}
            dataType={columnsByName.get(c)?.data_type ?? "text"}
            onFkClick={handlers.onFkClick}
          />
        </div>
      </td>
    );
  };

  return (
    <tr className={rowClass}>
      <td
        style={{ position: "sticky", left: 0, zIndex: 25 }}
        className={`px-3 py-0.5 w-8 shrink-0 text-center leading-none select-none border-r border-border/20 ${rowStateBg(
          isDeleted, isRowSelected, isNewRow, "bg-danger/20", "bg-accent/20", "bg-ok/20"
        )}`}
      >
        <Checkbox
          checked={isRowSelected}
          onClick={(e) => handlers.onCheckboxClick(e, i)}
          onChange={() => {}}
          aria-label={t("gridSelectRow")}
        />
      </td>
      {pinnedCols.map(renderCell)}
      <SpacerCell />
      {windowCols.map(renderCell)}
      <SpacerCell />
    </tr>
  );
});
