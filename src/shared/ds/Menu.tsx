import {
  cloneElement, useCallback, useEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import { IconButton } from "./IconButton";
import { SectionLabel } from "./SectionLabel";
import type { IconRef } from "./types";

export type MenuEntry =
  | { label: string; icon?: IconRef; shortcut?: string; danger?: boolean; disabled?: boolean; onSelect?: () => void }
  | { separator: true }
  | { heading: string };

export interface MenuProps {
  items: MenuEntry[];
  label?: string;
  onClose?: (reason?: "select" | "dismiss") => void;
  autoFocus?: boolean;
  style?: CSSProperties;
}

export interface MenuButtonProps {
  items: MenuEntry[];
  label?: string;
  icon?: IconRef;
  /** custom trigger element (must accept ref + onClick) */
  trigger?: ReactElement;
  /** Which trigger edge the menu aligns to: end (default, right) or start (left). */
  align?: "start" | "end";
}

const TYPEAHEAD_RESET_MS = 600;

export function Menu({ items, label, onClose, autoFocus, style }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const buf = useRef({ s: "", t: 0 });
  const [act, setAct] = useState(-1);

  const selectable = useMemo(
    () => items.flatMap((it, i) => ("label" in it && !it.disabled ? [i] : [])),
    [items],
  );

  useEffect(() => {
    if (autoFocus !== false) ref.current?.focus();
  }, [autoFocus]);

  const move = (d: number) => {
    if (!selectable.length) return;
    const p = selectable.indexOf(act);
    const n = p < 0 ? (d > 0 ? 0 : selectable.length - 1) : (p + d + selectable.length) % selectable.length;
    setAct(selectable[n]);
  };

  const pick = (it: MenuEntry) => {
    if (!("label" in it) || it.disabled) return;
    it.onSelect?.();
    onClose?.("select");
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // Portal events still bubble through React parents (for example a ListRow).
    e.stopPropagation();
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Home") { e.preventDefault(); setAct(selectable[0] ?? -1); }
    else if (e.key === "End") { e.preventDefault(); setAct(selectable[selectable.length - 1] ?? -1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (act >= 0) pick(items[act]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose?.("dismiss"); }
    else if (e.key.length === 1) {
      const now = Date.now();
      const b = buf.current;
      b.s = (now - b.t > TYPEAHEAD_RESET_MS ? "" : b.s) + e.key.toLowerCase();
      b.t = now;
      const m = selectable.find((i) => {
        const it = items[i];
        return "label" in it && it.label.toLowerCase().startsWith(b.s);
      });
      if (m != null) setAct(m);
    }
  };

  return (
    <div ref={ref} role="menu" tabIndex={-1} aria-label={label} className="ed-menu" style={{ outline: "none", ...style }} onKeyDown={onKey} onClick={(e) => e.stopPropagation()}>
      {items.map((it, i) => {
        if ("separator" in it) return <div key={i} className="ed-menu-sep" role="separator" />;
        if ("heading" in it) return <div key={i} className="ed-menu-heading"><SectionLabel>{it.heading}</SectionLabel></div>;
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={it.disabled}
            className={cx("ed-menu-item", it.danger && "is-danger", i === act && "is-active")}
            onMouseEnter={() => setAct(i)}
            onClick={() => pick(it)}
          >
            {renderIcon(it.icon, 16)}
            <span className="ed-menu-label">{it.label}</span>
            {it.shortcut ? <span className="ed-menu-shortcut">{it.shortcut}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

interface MenuAnchorPos { top?: number; bottom?: number; left?: number; right?: number; maxHeight: number }

export function MenuButton({ items, label, icon, trigger, align = "end" }: MenuButtonProps) {
  const { t } = useTranslation();
  const btn = useRef<HTMLElement>(null);
  const [pos, setPos] = useState<MenuAnchorPos | null>(null);
  const open = pos !== null;

  const measure = useCallback((): MenuAnchorPos | null => {
    const el = btn.current;
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0 && document.body.getBoundingClientRect().width > 0) return null;
    const margin = 8;
    const gap = 4;
    const below = window.innerHeight - r.bottom - gap - margin;
    const above = r.top - gap - margin;
    const flip = below < 220 && above > below;
    const maxHeight = Math.max(120, Math.min(360, flip ? above : below));
    const vert = flip
      ? { bottom: window.innerHeight - r.top + gap, maxHeight }
      : { top: r.bottom + gap, maxHeight };

    if (align === "start") {
      const left = Math.max(margin, Math.min(r.left, window.innerWidth - 220 - margin));
      return { ...vert, left };
    }
    const right = Math.max(margin, Math.min(window.innerWidth - r.right, window.innerWidth - 220 - margin));
    return { ...vert, right };
  }, [align]);

  const toggle = () => {
    if (open) { setPos(null); return; }
    setPos(measure());
  };

  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.(".ed-menu")) return;
      if (btn.current?.contains(target as Node)) return;
      setPos(null);
    };
    const reposition = (e?: Event) => {
      if (e?.target instanceof Element && e.target.closest(".ed-menu")) return;
      setPos(measure());
    };
    document.addEventListener("mousedown", out);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined" && btn.current) {
      ro = new ResizeObserver(() => setPos(measure()));
      ro.observe(btn.current);
    }
    return () => {
      document.removeEventListener("mousedown", out);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      ro?.disconnect();
    };
  }, [open, measure]);

  const close = (reason?: "select" | "dismiss") => {
    setPos(null);
    if (reason !== "select") {
      const el = btn.current;
      (el?.querySelector("button") ?? el)?.focus?.();
    }
  };

  const triggerNode = trigger ? (
    cloneElement(trigger, {
      ref: btn, onClick: toggle, "aria-haspopup": "menu", "aria-expanded": String(open),
    } as Record<string, unknown>)
  ) : (
    <span ref={btn} style={{ display: "inline-flex" }}>
      <IconButton
        icon={icon ?? "more-v"}
        label={label ?? t("dsActions")}
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        pressed={open ? true : undefined}
      />
    </span>
  );

  return (
    <>
      {triggerNode}
      {pos
        ? createPortal(
            <Menu
              items={items}
              label={label}
              onClose={close}
              style={{
                position: "fixed",
                top: pos.top,
                bottom: pos.bottom,
                left: pos.left,
                right: pos.right,
                maxHeight: pos.maxHeight,
                overflowY: "auto",
              }}
            />,
            document.body,
          )
        : null}
    </>
  );
}
