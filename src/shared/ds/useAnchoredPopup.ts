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

/** Open state + fixed position of a popup anchored under (or above, when short on room) an element. */
export function useAnchoredPopup(anchorRef: RefObject<HTMLElement | null>) {
  const [pos, setPos] = useState<PopupPos | null>(null);

  const measure = useCallback((): PopupPos | null => {
    const r = anchorRef.current?.getBoundingClientRect();
    if (!r) return null;
    const below = window.innerHeight - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    const flip = below < FLIP_BELOW_MIN && above > below;
    const width = Math.max(r.width, 160);
    const left = Math.min(Math.max(MARGIN, r.left), window.innerWidth - width - MARGIN);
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
    const reposition = () => setPos(measure());
    document.addEventListener("mousedown", out);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("mousedown", out);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [isOpen, anchorRef, measure]);

  return { pos, isOpen, open, close };
}
