import { useLayoutEffect, useMemo, useState } from "react";

/** Extra width rendered past each viewport edge so fast horizontal scrolls don't flash blank cells. */
const OVERSCAN_PX = 600;

export interface ColumnRange {
  /** First rendered column index (inclusive). */
  start: number;
  /** Past-the-end column index (exclusive). */
  end: number;
}

/** Prefix sums: `offsets[i]` is the left edge of column i, `offsets[n]` the total width. */
export function columnOffsets(widths: readonly number[]): number[] {
  const offsets = [0];
  for (const w of widths) offsets.push(offsets[offsets.length - 1] + w);
  return offsets;
}

/** Smallest index in [lo, hi) where `pred` holds, or `hi`; `pred` must be monotonic. */
function lowerBound(lo: number, hi: number, pred: (i: number) => boolean): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pred(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Columns intersecting `[scrollOffset - overscan, scrollOffset + viewportWidth + overscan)`. */
export function computeColumnRange(
  offsets: readonly number[],
  scrollOffset: number,
  viewportWidth: number,
  overscan: number
): ColumnRange {
  const count = offsets.length - 1;
  const viewStart = scrollOffset - overscan;
  const viewEnd = scrollOffset + viewportWidth + overscan;
  const start = lowerBound(0, count, (i) => offsets[i + 1] > viewStart);
  const end = lowerBound(start, count, (i) => offsets[i] >= viewEnd);
  return { start, end };
}

/**
 * Hysteresis over `computeColumnRange`: keep `prev` while it still covers the viewport plus
 * half the overscan on each side, so the DOM changes every ~overscan/2 px of scrolling instead
 * of at every column boundary. A frame without DOM changes is a cheap composited scroll.
 */
export function nextColumnRange(
  prev: ColumnRange,
  offsets: readonly number[],
  scrollOffset: number,
  viewportWidth: number,
  overscan: number
): ColumnRange {
  const count = offsets.length - 1;
  if (prev.end <= count && prev.start < prev.end) {
    const total = offsets[count];
    const needStart = Math.max(0, scrollOffset - overscan / 2);
    const needEnd = Math.min(total, scrollOffset + viewportWidth + overscan / 2);
    if (offsets[prev.start] <= needStart && offsets[prev.end] >= needEnd) return prev;
  }
  return computeColumnRange(offsets, scrollOffset, viewportWidth, overscan);
}

export interface ColumnWindow {
  windowCols: string[];
  /** Index (into the full column list) of the first rendered column. */
  startIndex: number;
  /** Width of the unrendered columns left of the window. */
  padLeft: number;
  /** Width of the unrendered columns right of the window. */
  padRight: number;
}

/**
 * Horizontal virtualization for the unpinned columns. Re-renders only when the rendered
 * column range changes (see `nextColumnRange`) — not on every scroll event, and not on
 * vertical scrolls.
 *
 * @param leftOffset x where the first unpinned column starts (checkbox + pinned widths).
 */
export function useColumnWindow(
  scrollRef: React.RefObject<HTMLElement | null>,
  cols: string[],
  widths: readonly number[],
  leftOffset: number
): ColumnWindow {
  const offsets = useMemo(() => columnOffsets(widths), [widths]);
  const [range, setRange] = useState<ColumnRange>({ start: 0, end: 0 });

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => ({
      scroll: el.scrollLeft - leftOffset,
      // A hidden tab reports 0; assume a window-wide viewport until the ResizeObserver fires.
      width: el.clientWidth || window.innerWidth,
    });
    const update = () => {
      const { scroll, width } = measure();
      setRange((prev) => {
        const next = nextColumnRange(prev, offsets, scroll, width, OVERSCAN_PX);
        return prev.start === next.start && prev.end === next.end ? prev : next;
      });
    };
    // Widths or the pinned offset changed: the previous indices may no longer fit, start fresh.
    const { scroll, width } = measure();
    const fresh = computeColumnRange(offsets, scroll, width, OVERSCAN_PX);
    setRange((prev) => (prev.start === fresh.start && prev.end === fresh.end ? prev : fresh));
    el.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [scrollRef, offsets, leftOffset]);

  // Clamp: the column list can shrink before the effect recomputes the range.
  const count = cols.length;
  const start = Math.min(range.start, count);
  const end = Math.min(Math.max(range.end, start), count);
  const windowCols = useMemo(() => cols.slice(start, end), [cols, start, end]);
  return {
    windowCols,
    startIndex: start,
    padLeft: offsets[start] ?? 0,
    padRight: (offsets[count] ?? 0) - (offsets[end] ?? 0),
  };
}
