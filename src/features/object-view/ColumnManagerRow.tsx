import type { DragEvent } from "react";
import { GripVertical, Pin } from "lucide-react";
import { Checkbox, KeyBadge, MenuButton, type MenuEntry } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { COLUMN_COLORS } from "./columnOrderStore";

export interface ColumnManagerRowProps {
  name: string;
  dataType?: string;
  isVisible: boolean;
  isPk: boolean;
  isFk: boolean;
  isPinned: boolean;
  isPinDisabled: boolean;
  colorId?: string;
  isDragging: boolean;
  isDropTarget: boolean;
  onToggle: () => void;
  onTogglePin?: () => void;
  onSetColor?: (color: string | null) => void;
  onDragStart: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
}

/** One column: drag handle, show/hide checkbox, full name, PK/FK badge, type, and a ⋯ menu for pin/colour. */
export function ColumnManagerRow(props: ColumnManagerRowProps) {
  const { t } = useTranslation();
  const { name, colorId, isPinned } = props;
  const colorDef = colorId ? COLUMN_COLORS.find((c) => c.id === colorId) : undefined;

  const items: MenuEntry[] = [];
  if (props.onTogglePin) {
    items.push({
      label: isPinned ? t("unpinColumn") : t("pinColumn"),
      disabled: !isPinned && props.isPinDisabled,
      onSelect: props.onTogglePin,
    });
  }
  if (props.onSetColor) {
    const setColor = props.onSetColor;
    items.push({ separator: true }, { heading: t("columnColor") });
    items.push({ label: t("colorNone"), onSelect: () => setColor(null) });
    for (const c of COLUMN_COLORS) items.push({ label: t(c.labelKey), onSelect: () => setColor(c.id) });
  }

  return (
    <div
      role="listitem"
      data-testid={`colmgr-row-${name}`}
      className="ed-listrow"
      style={{
        opacity: props.isDragging ? 0.4 : 1,
        boxShadow: props.isDropTarget ? "inset 0 2px 0 var(--accent)" : undefined,
      }}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
    >
      <span
        draggable
        title={t("dragToReorder")}
        aria-label={t("dragToReorder")}
        data-testid={`colmgr-handle-${name}`}
        style={{ cursor: "grab", display: "inline-flex", color: "var(--text-tertiary)" }}
        onDragStart={props.onDragStart}
        onDragEnd={props.onDragEnd}
      >
        <GripVertical size={16} />
      </span>
      <Checkbox checked={props.isVisible} onChange={props.onToggle} aria-label={name} />
      <div className="flex-1 min-w-0 flex items-center gap-1.5 py-0.5">
        {colorDef ? <span className={`size-2 rounded-full shrink-0 ${colorDef.dotClass}`} title={t(colorDef.labelKey)} /> : null}
        <span className="ed-listrow-label" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>{name}</span>
        {props.isPk ? <KeyBadge kind="PK" /> : null}
        {props.isFk ? <KeyBadge kind="FK" /> : null}
        {isPinned ? <Pin size={14} aria-label={t("unpinColumn")} style={{ color: "var(--accent-text)" }} /> : null}
      </div>
      {props.dataType ? <span className="ed-listrow-meta" style={{ fontFamily: "var(--font-mono)" }}>{props.dataType}</span> : null}
      {items.length > 0 ? <MenuButton items={items} label={t("colMgrRowActions")} icon="more-h" /> : null}
    </div>
  );
}
