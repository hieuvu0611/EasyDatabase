import { memo } from "react";
import { Checkbox } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { ColumnInfo, ForeignKeyInfo, Row } from "../../shared/types";
import { cellByName, type ColumnIndex } from "../../shared/resultSet";
import { COLUMN_COLORS } from "./columnOrderStore";
import { CHECKBOX_COL_WIDTH } from "./gridLayout";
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

function rowStateBg(isDeleted: boolean, isRowSelected: boolean, isNewRow: boolean, isAltRow: boolean): string {
  if (isDeleted) return "bg-[color-mix(in_srgb,var(--surface)_88%,var(--destructive))]";
  if (isRowSelected) return "bg-[color-mix(in_srgb,var(--surface)_84%,var(--accent))]";
  if (isNewRow) return "bg-[color-mix(in_srgb,var(--surface)_88%,var(--success))]";
  return isAltRow ? "bg-[var(--row-alt)]" : "bg-[var(--surface)]";
}

function rowBaseColor(isDeleted: boolean, isRowSelected: boolean, isNewRow: boolean, isAltRow: boolean): string {
  if (isDeleted) return "color-mix(in srgb, var(--surface) 88%, var(--destructive))";
  if (isRowSelected) return "color-mix(in srgb, var(--surface) 84%, var(--accent))";
  if (isNewRow) return "color-mix(in srgb, var(--surface) 88%, var(--success))";
  return isAltRow ? "var(--row-alt)" : "var(--surface)";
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
  const isAltRow = i % 2 === 1;

  let rowClass = "hover:bg-[var(--hover)]";
  if (isDeleted) {
    rowClass += " bg-[color-mix(in_srgb,var(--surface)_90%,var(--destructive))] text-danger/60 line-through opacity-75";
  } else if (isRowSelected) {
    rowClass += " bg-[color-mix(in_srgb,var(--surface)_88%,var(--accent))]";
  } else if (isNewRow) {
    rowClass += " bg-[color-mix(in_srgb,var(--surface)_90%,var(--success))]";
  } else if (isAltRow) {
    rowClass += " bg-[var(--row-alt)]";
  }

  const renderCell = (c: string) => {
    const isSticky = stickyLeftOffsets.has(c);
    const assignedColor = columnColors[c];
    const colorDef = assignedColor ? COLUMN_COLORS.find((def) => def.id === assignedColor) : null;
    const isSelectedCol = selectedColumn === c;
    const baseBg = rowBaseColor(isDeleted, isRowSelected, isNewRow, isAltRow);
    const stickyStyle = isSticky
      ? {
          position: "sticky" as const,
          left: stickyLeftOffsets.get(c) ?? 0,
          zIndex: 20,
          backgroundColor: isSelectedCol
            ? `color-mix(in srgb, ${baseBg} 95%, var(--accent))`
            : colorDef
              ? `color-mix(in srgb, ${baseBg} 96%, ${colorDef.tintVar})`
              : baseBg,
        }
      : undefined;
    const cellBgCls = isSticky
      ? ""
      : `${colorDef ? colorDef.cellBgClass : ""} ${isSelectedCol ? "bg-accent/5" : ""}`;
    const isForeignKey = fkMap.has(c);

    return (
      <td
        key={c}
        // Widths come from the table's <colgroup>; per-cell widths would make a resize restyle every cell.
        style={stickyStyle}
        onClick={() => handlers.onCellClick(i, c)}
        onContextMenu={(e) => handlers.onCellContextMenu(e, i, c, row)}
        className={`px-3 py-0.5 text-table font-mono text-fg/90 select-text border-b border-border/50 ${
          lastPinnedCol === c
            ? "border-r-2 border-r-accent/70 shadow-[3px_0_6px_-2px_var(--separator)]"
            : isSticky
            ? "border-r border-border/40"
            : "border-r border-border/15"
        } ${colorDef ? colorDef.cellBorderClass : ""} ${cellBgCls} ${
          isSelectedCol ? "outline outline-1 -outline-offset-1 outline-accent" : ""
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
        style={{ position: "sticky", left: 0, zIndex: 25, width: CHECKBOX_COL_WIDTH, minWidth: CHECKBOX_COL_WIDTH }}
        className={`p-0 shrink-0 leading-none select-none border-r border-b border-border/40 ${rowStateBg(
          isDeleted, isRowSelected, isNewRow, isAltRow
        )}`}
      >
        <div className="flex items-center justify-center w-full h-full py-0.5">
          <Checkbox
            checked={isRowSelected}
            onClick={(e) => handlers.onCheckboxClick(e, i)}
            onChange={() => {}}
            aria-label={t("gridSelectRow")}
          />
        </div>
      </td>
      {pinnedCols.map(renderCell)}
      <SpacerCell />
      {windowCols.map(renderCell)}
      <SpacerCell />
    </tr>
  );
});
