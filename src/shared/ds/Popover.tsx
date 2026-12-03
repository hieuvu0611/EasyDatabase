import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface PopoverProps {
  title?: ReactNode;
  label?: string;
  width?: number;
  arrow?: boolean;
  arrowX?: number;
  maxHeight?: number;
  style?: CSSProperties;
  children?: ReactNode;
}

export interface PopoverButtonProps {
  trigger: ReactElement;
  title?: ReactNode;
  width?: number;
  children?: ReactNode;
}

const DEFAULT_WIDTH = 280;
const VIEWPORT_MARGIN = 8;

export function Popover({ title, label, width = DEFAULT_WIDTH, arrow = true, arrowX = 24, maxHeight, style, children }: PopoverProps) {
  return (
    <div
      role="dialog"
      aria-label={typeof title === "string" ? title : label}
      className="ed-popover"
      style={{ "--w": `${width}px`, ...style } as CSSProperties}
    >
      {arrow ? <span className="ed-popover-arrow" style={{ "--ax": `${arrowX}px` } as CSSProperties} /> : null}
      <div style={maxHeight ? { maxHeight: Math.max(120, maxHeight - 24), overflowY: "auto" } : undefined}>
        {title ? <div className="ed-popover-title">{title}</div> : null}
        {children}
      </div>
    </div>
  );
}

interface PopoverPos { left: number; top?: number; bottom?: number; ax: number; maxHeight: number; flipped: boolean }

export function PopoverButton({ trigger, title, width = DEFAULT_WIDTH, children }: PopoverButtonProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<PopoverPos | null>(null);
  const open = pos !== null;

  const measure = useCallback((): PopoverPos | null => {
    const el = ref.current;
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0 && document.body.getBoundingClientRect().width > 0) return null;
    const clampedW = Math.min(width, window.innerWidth - VIEWPORT_MARGIN * 2);
    const left = Math.max(VIEWPORT_MARGIN, Math.min(r.left, window.innerWidth - clampedW - VIEWPORT_MARGIN));
    const ax = Math.max(12, Math.min(clampedW - 20, r.left + r.width / 2 - left - 5));
    const below = window.innerHeight - r.bottom - 8 - VIEWPORT_MARGIN;
    const above = r.top - 8 - VIEWPORT_MARGIN;
    const flipped = below < 220 && above > below;
    const maxHeight = Math.max(140, flipped ? above : below);
    return flipped
      ? { left, bottom: window.innerHeight - r.top + 8, ax, maxHeight, flipped: true }
      : { left, top: r.bottom + 8, ax, maxHeight, flipped: false };
  }, [width]);

  const toggle = () => {
    if (open) { setPos(null); return; }
    setPos(measure());
  };

  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(target as Node)) return;
      if (!target?.closest?.(".ed-popover")) setPos(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPos(null);
      }
    };
    const reposition = (e?: Event) => {
      if (e?.target instanceof Element && e.target.closest(".ed-popover")) return;
      setPos(measure());
    };
    document.addEventListener("mousedown", out);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined" && ref.current) {
      ro = new ResizeObserver(() => setPos(measure()));
      ro.observe(ref.current);
    }
    return () => {
      document.removeEventListener("mousedown", out);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      ro?.disconnect();
    };
  }, [open, measure]);

  return (
    <>
      <span ref={ref} style={{ display: "inline-flex" }} onClick={toggle} aria-expanded={open}>
        {trigger}
      </span>
      {pos
        ? createPortal(
            <Popover
              title={title}
              width={width}
              arrow={!pos.flipped}
              arrowX={pos.ax}
              maxHeight={pos.maxHeight}
              style={{
                position: "fixed",
                left: pos.left,
                top: pos.top,
                bottom: pos.bottom,
              }}
            >
              {children}
            </Popover>,
            document.body,
          )
        : null}
    </>
  );
}
