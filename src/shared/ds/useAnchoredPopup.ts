import { useCallback, useEffect, useState, type RefObject } from "react";

const GAP = 4;
const MARGIN = 8;
const MAX_HEIGHT = 280;
const FLIP_BELOW_MIN = 160;

export interface PopupPos {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  maxHeight: number;
}

function isAnchorHidden(el: HTMLElement, r: DOMRect): boolean {
  if (!el.isConnected) return true;
  if (r.width === 0 && r.height === 0 && document.body.getBoundingClientRect().width > 0) return true;
  return false;
}

/** Open state + fixed position of a popup anchored under (or above, when short on room) an element. */
export function useAnchoredPopup(anchorRef: RefObject<HTMLElement | null>) {
  const [pos, setPos] = useState<PopupPos | null>(null);

  const measure = useCallback((): PopupPos | null => {
    const el = anchorRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (isAnchorHidden(el, r)) return null;
    const below = window.innerHeight - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    const flip = below < FLIP_BELOW_MIN && above > below;
    const width = Math.min(Math.max(r.width, 160), window.innerWidth - MARGIN * 2);
    const left = Math.max(MARGIN, Math.min(r.left, window.innerWidth - width - MARGIN));
    return flip
      ? { left, bottom: window.innerHeight - r.top + GAP, width, maxHeight: Math.min(MAX_HEIGHT, above) }
      : { left, top: r.bottom + GAP, width, maxHeight: Math.min(MAX_HEIGHT, below) };
  }, [anchorRef]);

  const open = useCallback(() => setPos(measure()), [measure]);
  const close = useCallback(() => setPos(null), []);
  const isOpen = pos !== null;

  useEffect(() => {
    if (!isOpen) return;
    const out = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (anchorRef.current?.contains(target as Node)) return;
      if (!target?.closest?.(".ed-listbox")) setPos(null);
    };
    const reposition = (e?: Event) => {
      if (e?.target instanceof Element && e.target.closest(".ed-listbox")) return;
      setPos(measure());
    };
    document.addEventListener("mousedown", out);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined" && anchorRef.current) {
      ro = new ResizeObserver(() => setPos(measure()));
      ro.observe(anchorRef.current);
    }
    return () => {
      document.removeEventListener("mousedown", out);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      ro?.disconnect();
    };
  }, [isOpen, anchorRef, measure]);

  return { pos, isOpen, open, close };
}
