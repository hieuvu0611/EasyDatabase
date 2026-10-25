import { useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { Menu, type MenuEntry } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

export interface CellMenuTarget {
  x: number;
  y: number;
  rowIndex: number;
  column: string;
  value: unknown;
  row: Record<string, unknown>;
}

export interface CellMenuActions {
  copyValue: () => void;
  copyRowJson: () => void;
  copyColumn: () => void;
  filter: (mode: "replace" | "and" | "exclude") => void;
  expand: () => void;
  deleteRow: () => void;
  canDeleteRow: boolean;
}

interface Props {
  target: CellMenuTarget;
  hasFilter: boolean;
  actions: CellMenuActions;
  onClose: () => void;
}

/** Right-click menu of a grid cell/row (ds Menu: copy / filter / expand / delete). */
export function GridCellContextMenu({ target, hasFilter, actions, onClose }: Props) {
  const { t } = useTranslation();

  useEffect(() => {
    const close = (e: Event) => {
      if ((e.target as Element | null)?.closest?.(".ed-menu")) return;
      onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("contextmenu", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("contextmenu", close);
    };
  }, [onClose]);

  const items = useMemo<MenuEntry[]>(
    () => [
      { heading: target.column },
      { label: t("copyCellValue"), icon: "copy", shortcut: "⌘C", onSelect: actions.copyValue },
      { label: t("copyRowJson"), icon: "copy", onSelect: actions.copyRowJson },
      { label: t("copyColumnName"), icon: "copy", onSelect: actions.copyColumn },
      { separator: true },
      { label: t("filterByValueReplace"), icon: "filter", onSelect: () => actions.filter("replace") },
      ...(hasFilter
        ? [{ label: t("filterByValueAnd"), icon: "filter", onSelect: () => actions.filter("and") }]
        : []),
      { label: t("filterByValueExclude"), icon: "filter", onSelect: () => actions.filter("exclude") },
      { label: t("expandValue"), icon: "maximize", onSelect: actions.expand },
      { separator: true },
      {
        label: t("gridDeleteRowContext"),
        icon: "trash",
        danger: true,
        disabled: !actions.canDeleteRow,
        onSelect: actions.deleteRow,
      },
    ],
    [target.column, hasFilter, actions, t],
  );

  return createPortal(
    <Menu
      items={items}
      label={target.column}
      onClose={onClose}
      style={{ position: "fixed", top: target.y, left: target.x }}
    />,
    document.body,
  );
}
