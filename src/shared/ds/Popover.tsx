import { useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface PopoverProps {
  title?: ReactNode;
  label?: string;
  width?: number;
  arrow?: boolean;
  arrowX?: number;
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

export function Popover({ title, label, width = DEFAULT_WIDTH, arrow = true, arrowX = 24, style, children }: PopoverProps) {
  return (
    <div
      role="dialog"
      aria-label={typeof title === "string" ? title : label}
      className="ed-popover"
      style={{ "--w": `${width}px`, ...style } as CSSProperties}
    >
      {arrow ? <span className="ed-popover-arrow" style={{ "--ax": `${arrowX}px` } as CSSProperties} /> : null}
      {title ? <div className="ed-popover-title">{title}</div> : null}
      {children}
    </div>
  );
}

interface PopoverPos { left: number; top: number; ax: number }

export function PopoverButton({ trigger, title, width = DEFAULT_WIDTH, children }: PopoverButtonProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<PopoverPos | null>(null);
  const open = pos !== null;

  const toggle = () => {
    if (open) { setPos(null); return; }
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.min(Math.max(VIEWPORT_MARGIN, r.left), window.innerWidth - width - VIEWPORT_MARGIN);
    setPos({ left, top: r.bottom + 8, ax: Math.max(12, r.left + r.width / 2 - left - 5) });
  };

  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(target as Node)) return;
      if (!target?.closest?.(".ed-popover")) setPos(null);
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setPos(null); };
    document.addEventListener("mousedown", out);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", out);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <>
      <span ref={ref} style={{ display: "inline-flex" }} onClick={toggle} aria-expanded={open}>
        {trigger}
      </span>
      {pos
        ? createPortal(
            <Popover title={title} width={width} arrowX={pos.ax} style={{ position: "fixed", left: pos.left, top: pos.top }}>
              {children}
            </Popover>,
            document.body,
          )
        : null}
    </>
  );
}
