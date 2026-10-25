import { memo } from "react";
import { GripVertical, Pin } from "lucide-react";
import { useTranslation } from "../../hooks/useTranslation";
import { COLUMN_COLORS } from "./columnOrderStore";

export interface HeaderCellProps {
  column: string;
  isDragging: boolean;
  isDragOver: boolean;
  isSticky: boolean;
  stickyLeft: number;
  isLastPinned: boolean;
  colorId: string | undefined;
  sortDirection: "ASC" | "DESC" | null;
  onSortToggle: (column: string) => void;
  onDragStart: (column: string, e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (column: string, e: React.DragEvent) => void;
  onDragLeave: (column: string, e: React.DragEvent) => void;
  onDrop: (column: string, e: React.DragEvent) => void;
  onResizeStart: (column: string, e: React.MouseEvent) => void;
  onResetWidth: (column: string) => void;
}

/** One sortable, draggable, resizable header cell of the data grid. */
export const DataGridHeaderCell = memo(function DataGridHeaderCell(p: HeaderCellProps) {
  const { t } = useTranslation();
  const c = p.column;
  const colorDef = p.colorId ? COLUMN_COLORS.find((def) => def.id === p.colorId) : null;
  const borderCls = p.isLastPinned
    ? "border-r-2 border-r-accent/70 shadow-[3px_0_6px_-2px_var(--separator)]"
    : p.isSticky
    ? "border-r border-separator"
    : "border-r border-separator/40";
  const bgCls = colorDef ? `${colorDef.headerBorderClass} ${colorDef.headerBgClass}` : p.isSticky ? "bg-surface" : "";

  return (
    <th
      style={p.isSticky ? { position: "sticky", left: p.stickyLeft, zIndex: 30 } : undefined}
      onDragOver={(e) => p.onDragOver(c, e)}
      onDragLeave={(e) => p.onDragLeave(c, e)}
      onDrop={(e) => p.onDrop(c, e)}
      className={`relative px-2 py-2 whitespace-nowrap transition-colors group ${p.isDragging ? "opacity-40" : ""} ${
        p.isDragOver ? "border-l-2 border-l-accent bg-accent/20" : ""
      } ${borderCls} ${bgCls}`}
    >
      <div className="flex items-center justify-between gap-1 overflow-hidden pr-2">
        <div
          draggable
          onDragStart={(e) => p.onDragStart(c, e)}
          onDragEnd={p.onDragEnd}
          style={{ WebkitUserDrag: "element" } as React.CSSProperties}
          className="cursor-grab active:cursor-grabbing text-muted/30 group-hover:text-muted hover:text-fg transition-colors shrink-0 p-0.5"
          title={t("dragToReorder")}
        >
          <GripVertical size={15} />
        </div>
        <div
          className="flex items-center gap-1.5 truncate flex-1 min-w-0 cursor-pointer select-none"
          onClick={() => p.onSortToggle(c)}
        >
          {colorDef && (
            <span className={`w-2 h-2 rounded-full shrink-0 shadow-sm ${colorDef.dotClass}`} title={t(colorDef.labelKey)} />
          )}
          {p.isSticky && (
            <span title={t("pinColumn")} className="shrink-0 flex items-center">
              <Pin size={14} className="text-accent fill-accent shrink-0" />
            </span>
          )}
          <span className="text-table font-semibold text-muted truncate">{c}</span>
          {p.sortDirection ? (
            <span className="text-accent text-table shrink-0">{p.sortDirection === "ASC" ? "▲" : "▼"}</span>
          ) : (
            <span className="text-muted/0 group-hover:text-muted/60 text-table transition-opacity shrink-0">↕</span>
          )}
        </div>
      </div>
      <div
        draggable={false}
        onDragStart={(e) => e.stopPropagation()}
        onMouseDown={(e) => p.onResizeStart(c, e)}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => {
          e.stopPropagation();
          p.onResetWidth(c);
        }}
        className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-accent/80 active:bg-accent transition-colors z-20 group-hover:bg-separator"
        title={t("gridResizeHint")}
      />
    </th>
  );
});
