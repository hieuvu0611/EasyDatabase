import { useMemo, useState } from "react";
import type { DragEvent } from "react";
import { Button, Modal, SearchField } from "../../shared/ds";
import type { ColumnInfo, ForeignKeyInfo } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";
import { reorderColumns, MAX_PINNED_COLUMNS } from "./columnOrderStore";
import { ColumnManagerRow } from "./ColumnManagerRow";

export interface ColumnManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  connId: string;
  table: string;
  columns: ColumnInfo[];
  orderedColumns: string[];
  hiddenColumns: ReadonlySet<string>;
  primaryKey: string | null;
  foreignKeys: ForeignKeyInfo[];
  pinnedColumns?: string[];
  columnColors?: Record<string, string>;
  onSaveOrder: (newOrder: string[]) => void;
  onToggleColumn: (col: string) => void;
  onTogglePin?: (col: string) => void;
  onSetColor?: (col: string, color: string | null) => void;
  onShowAll: () => void;
  onHideAll: () => void;
  onResetOrder: () => void;
}

const EMPTY_PINNED: string[] = [];
const EMPTY_COLORS: Record<string, string> = {};
const MODAL_HEIGHT = 560;

export function ColumnManagerModal({
  isOpen,
  onClose,
  columns,
  orderedColumns,
  hiddenColumns,
  primaryKey,
  foreignKeys,
  pinnedColumns = EMPTY_PINNED,
  columnColors = EMPTY_COLORS,
  onSaveOrder,
  onToggleColumn,
  onTogglePin,
  onSetColor,
  onShowAll,
  onHideAll,
  onResetOrder,
}: ColumnManagerModalProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [dragSource, setDragSource] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const columnsByName = useMemo(() => new Map(columns.map((c) => [c.name, c])), [columns]);
  const fkColumns = useMemo(
    () => new Set(foreignKeys.flatMap((fk) => fk.columns.split(",").map((c) => c.trim()))),
    [foreignKeys]
  );
  const fullOrder = useMemo(
    () => (orderedColumns.length > 0 ? orderedColumns : columns.map((c) => c.name)),
    [orderedColumns, columns]
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? fullOrder.filter((c) => c.toLowerCase().includes(q)) : fullOrder;
  }, [fullOrder, query]);

  const visibleCount = fullOrder.filter((c) => !hiddenColumns.has(c)).length;
  const isPinLimitReached = pinnedColumns.length >= MAX_PINNED_COLUMNS;

  const clearDrag = () => {
    setDragSource(null);
    setDropTarget(null);
  };
  const handleDrop = (col: string, e: DragEvent) => {
    e.preventDefault();
    const source = e.dataTransfer.getData("text/plain") || dragSource;
    if (source && source !== col) onSaveOrder(reorderColumns(fullOrder, source, col));
    clearDrag();
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      size="md"
      height={MODAL_HEIGHT}
      title={t("manageColumns")}
      subtitle={t("colMgrCount").replace("{visible}", String(visibleCount)).replace("{total}", String(fullOrder.length))}
      footerStart={
        <Button variant="borderless" onClick={onResetOrder}>
          {t("resetToDefault")}
        </Button>
      }
      footer={
        <Button variant="primary" onClick={onClose}>
          {t("colMgrDone")}
        </Button>
      }
    >
      <div className="flex flex-1 min-h-0 flex-col gap-2">
        <div className="shrink-0 flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <SearchField
              value={query}
              onValueChange={setQuery}
              placeholder={t("searchColumns")}
              aria-label={t("searchColumns")}
            />
          </div>
          <Button size="sm" variant="borderless" onClick={onShowAll}>{t("showAllColumns")}</Button>
          <Button size="sm" variant="borderless" onClick={onHideAll}>{t("hideAllColumns")}</Button>
        </div>
        <div role="list" className="flex flex-1 min-h-0 flex-col gap-0.5 overflow-y-auto pr-1 pb-2">
          {filtered.length === 0 ? (
            <p style={{ color: "var(--text-tertiary)" }}>{t("colMgrNoMatch")}</p>
          ) : (
            filtered.map((name) => {
              const isPinned = pinnedColumns.includes(name);
              return (
                <ColumnManagerRow
                  key={name}
                  name={name}
                  dataType={columnsByName.get(name)?.data_type}
                  isVisible={!hiddenColumns.has(name)}
                  isPk={name === primaryKey || Boolean(columnsByName.get(name)?.is_pk)}
                  isFk={fkColumns.has(name)}
                  isPinned={isPinned}
                  isPinDisabled={isPinLimitReached}
                  colorId={columnColors[name]}
                  isDragging={dragSource === name}
                  isDropTarget={dropTarget === name && dragSource !== name}
                  onToggle={() => onToggleColumn(name)}
                  onTogglePin={onTogglePin ? () => onTogglePin(name) : undefined}
                  onSetColor={onSetColor ? (color) => onSetColor(name, color) : undefined}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/plain", name);
                    e.dataTransfer.effectAllowed = "move";
                    setDragSource(name);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dropTarget !== name) setDropTarget(name);
                  }}
                  onDrop={(e) => handleDrop(name, e)}
                  onDragEnd={clearDrag}
                />
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
}
