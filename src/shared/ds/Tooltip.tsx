import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { KbdGroup } from "./Kbd";

export interface TooltipProps {
  label: ReactNode;
  shortcut?: string;
  placement?: "top" | "bottom";
  delay?: number;
  open?: boolean;
  children: ReactNode;
}

const DEFAULT_DELAY_MS = 400;
const GAP = 6;
const MARGIN = 8;

interface TipPos { left: number; top: number }

export function Tooltip({ label, shortcut, placement, delay, open, children }: TooltipProps) {
  const [show, setShow] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isOpen = open ?? show;
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<TipPos | null>(null);

  const enter = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setShow(true), delay ?? DEFAULT_DELAY_MS);
  };
  const leave = () => {
    clearTimeout(timer.current);
    setShow(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // Rendered in a body portal (position: fixed) so no ancestor overflow/stacking context can clip or cover it.
  useLayoutEffect(() => {
    if (!isOpen || !label) { setPos(null); return; }
    const r = wrapRef.current?.getBoundingClientRect();
    const t = tipRef.current?.getBoundingClientRect();
    if (!r || !t) return;
    const room = t.height + GAP + MARGIN;
    const wantBottom = placement === "bottom";
    const bottom = wantBottom ? window.innerHeight - r.bottom >= room || r.top < room : r.top < room;
    const top = bottom ? r.bottom + GAP : r.top - GAP - t.height;
    const left = Math.min(Math.max(MARGIN, r.left + r.width / 2 - t.width / 2), window.innerWidth - t.width - MARGIN);
    setPos({ left, top });
  }, [isOpen, label, placement]);

  useEffect(() => {
    if (!isOpen || open !== undefined) return;
    const hide = () => { clearTimeout(timer.current); setShow(false); };
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("pointerdown", hide, true);
    window.addEventListener("keydown", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("keydown", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, [isOpen, open]);

  const handleFocus = (e: FocusEvent<HTMLSpanElement>) => {
    const target = e.target;
    if (target instanceof HTMLElement && typeof target.matches === "function") {
      try {
        if (!target.matches(":focus-visible")) return;
      } catch {
        // Environments without :focus-visible fall through
      }
    }
    enter();
  };

  return (
    <span
      ref={wrapRef}
      className="ed-tooltip-wrap"
      onMouseEnter={enter}
      onMouseLeave={leave}
      onFocus={handleFocus}
      onBlur={leave}
      onPointerDown={leave}
      onClick={leave}
    >
      {children}
      {isOpen && label
        ? createPortal(
            <span
              ref={tipRef}
              role="tooltip"
              className="ed-tooltip"
              style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
            >
              {label}
              {shortcut ? <KbdGroup keys={shortcut} /> : null}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}
