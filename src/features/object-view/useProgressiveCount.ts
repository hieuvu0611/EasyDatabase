import { useEffect, useState } from "react";

/**
 * How many of `total` items to render: one `chunk` at first, then one more chunk per
 * macrotask until all are rendered. Mounting a large list in slices keeps each render
 * short instead of blocking the main thread in one long task, and — unlike virtualization —
 * never unmounts an item, so per-item state survives scrolling.
 *
 * The count only restarts when `resetKey` changes (a different page or query); a refresh
 * of the same page keeps what is already mounted.
 */
export function useProgressiveCount(total: number, resetKey: string, chunk: number): number {
  const [state, setState] = useState({ key: resetKey, count: chunk });
  // Reset during render (not in an effect) so the new page's first paint is already one chunk.
  const current = state.key === resetKey ? state : { key: resetKey, count: chunk };
  if (current !== state) setState(current);

  const shown = Math.min(current.count, total);
  useEffect(() => {
    if (shown >= total) return;
    const id = setTimeout(() => setState((s) => ({ key: s.key, count: s.count + chunk })), 0);
    return () => clearTimeout(id);
  }, [shown, total, chunk]);

  return shown;
}
