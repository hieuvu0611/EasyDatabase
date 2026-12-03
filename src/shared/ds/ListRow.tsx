import { useEffect, useState, type MouseEvent, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { Button } from "./Button";
import { cx } from "./cx";
import { Icon, renderIcon } from "./Icon";
import { Menu, type MenuEntry } from "./Menu";
import { Tooltip } from "./Tooltip";
import type { IconRef } from "./types";

export interface ListRowProps {
  label?: ReactNode;
  description?: ReactNode;
  leading?: IconRef;
  expanded?: boolean;
  depth?: number;
  badges?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  warning?: string;
  density?: "compact" | "default" | "comfortable";
  role?: string;
  /** Right-click / Shift+F10 menu: every row action must also be here (no hover-only actions). */
  contextMenu?: MenuEntry[];
  confirm?: { message: ReactNode; confirmLabel?: string; onConfirm: () => void; onCancel: () => void };
  onClick?: (e: SyntheticEvent) => void;
  onDoubleClick?: (e: MouseEvent) => void;
}

interface MenuPos { left: number; top: number; maxHeight: number }

const MENU_FALLBACK_W = 240;
const MENU_FALLBACK_H = 280;
const MENU_MARGIN = 8;

function clampMenuPos(x: number, y: number): MenuPos {
  const left = Math.max(MENU_MARGIN, Math.min(x, window.innerWidth - MENU_FALLBACK_W - MENU_MARGIN));
  const maxHeight = Math.max(140, window.innerHeight - MENU_MARGIN * 2);
  const top = Math.max(MENU_MARGIN, Math.min(y, window.innerHeight - Math.min(MENU_FALLBACK_H, maxHeight) - MENU_MARGIN));
  return { left, top, maxHeight };
}

function useContextMenu(items?: MenuEntry[]) {
  const [pos, setPos] = useState<MenuPos | null>(null);

  useEffect(() => {
    if (!pos) return;
    const out = (e: globalThis.MouseEvent) => {
      const el = e.target as Element | null;
      if (!el?.closest || !el.closest(".ed-menu")) setPos(null);
    };
    const close = () => setPos(null);
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest(".ed-menu")) return;
      setPos(null);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setPos(null);
    };
    document.addEventListener("mousedown", out);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", out);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pos]);

  const open = (e: SyntheticEvent) => {
    if (!items || items.length === 0) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const m = e.nativeEvent as globalThis.MouseEvent;
    setPos(m.clientX ? clampMenuPos(m.clientX, m.clientY) : clampMenuPos(r.left + 16, r.bottom));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) open(e);
  };
  const menu = pos && items
    ? createPortal(
        <Menu
          items={items}
          onClose={() => setPos(null)}
          style={{ position: "fixed", left: pos.left, top: pos.top, maxHeight: pos.maxHeight, overflowY: "auto" }}
        />,
        document.body,
      )
    : null;
  return { open, onKey, menu };
}

export function ListRow(props: ListRowProps) {
  const { t } = useTranslation();
  const cm = useContextMenu(props.contextMenu);
  const indent = 8 + (props.depth ?? 0) * 14;

  if (props.confirm) {
    const { message, confirmLabel, onConfirm, onCancel } = props.confirm;
    return (
      <div className={cx("ed-listrow", `ed-listrow-${props.density ?? "default"}`, "ed-listrow-confirm")} role="alert" style={{ paddingLeft: indent }}>
        <Icon name="alert" size={14} />
        <div className="ed-listrow-main"><span className="ed-listrow-label">{message}</span></div>
        <span className="ed-listrow-actions">
          <Button size="sm" variant="destructive-primary" onClick={onConfirm}>{confirmLabel ?? t("dsDataYes")}</Button>
          <Button size="sm" variant="borderless" onClick={onCancel}>{t("dsDataNo")}</Button>
        </span>
      </div>
    );
  }

  return (
    <div
      role={props.role ?? "option"}
      aria-selected={props.selected ? "true" : undefined}
      aria-disabled={props.disabled ? "true" : undefined}
      aria-expanded={props.expanded != null ? String(!!props.expanded) as "true" | "false" : undefined}
      tabIndex={props.disabled ? -1 : 0}
      className={cx("ed-listrow", props.density && props.density !== "default" && `ed-listrow-${props.density}`, props.disabled && "is-disabled")}
      style={{ paddingLeft: indent }}
      onClick={props.disabled ? undefined : props.onClick}
      onDoubleClick={props.onDoubleClick}
      onContextMenu={props.contextMenu ? cm.open : undefined}
      onKeyDown={(e) => {
        cm.onKey(e);
        if (e.key === "Enter" && props.onClick && !props.disabled) props.onClick(e);
      }}
    >
      {props.expanded != null || props.leading ? (
        <span className="ed-listrow-leading">
          {props.expanded != null ? <Icon name="chevron-right" size={14} className={cx("ed-chev", props.expanded && "open")} /> : null}
          {props.leading ? renderIcon(props.leading, 16) : null}
        </span>
      ) : null}
      <div className="ed-listrow-main">
        <span className="ed-listrow-label" title={typeof props.label === "string" ? props.label : undefined}>{props.label}</span>
        {props.description ? <span className="ed-listrow-desc">{props.description}</span> : null}
      </div>
      {props.warning ? (
        <Tooltip label={props.warning}>
          <span className="ed-listrow-warn-icon" tabIndex={0} aria-label={props.warning}><Icon name="alert" size={14} /></span>
        </Tooltip>
      ) : null}
      {props.badges ? <span className="ed-listrow-badges">{props.badges}</span> : null}
      {props.meta != null ? <span className="ed-listrow-meta">{props.meta}</span> : null}
      {props.actions ? <span className="ed-listrow-actions" onClick={(e) => e.stopPropagation()}>{props.actions}</span> : null}
      {cm.menu}
    </div>
  );
}
