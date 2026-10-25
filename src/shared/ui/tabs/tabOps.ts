/** Pure tab-list operations shared by the workspace and SQL console tab bars. */
export interface TabLike {
  id: string;
  pinned?: boolean;
}

export type CloseMode = "self" | "others" | "right" | "all";

/** Pinned tabs first, keeping relative order within each group. */
export function pinnedFirst<T extends TabLike>(tabs: T[]): T[] {
  return [...tabs.filter((t) => t.pinned), ...tabs.filter((t) => !t.pinned)];
}

/** Moves `fromId` to the index of `toId`. Tabs cannot cross the pinned/unpinned boundary. */
export function moveTab<T extends TabLike>(tabs: T[], fromId: string, toId: string): T[] {
  const from = tabs.findIndex((t) => t.id === fromId);
  const to = tabs.findIndex((t) => t.id === toId);
  if (from < 0 || to < 0 || from === to) return tabs;
  if (Boolean(tabs[from].pinned) !== Boolean(tabs[to].pinned)) return tabs;
  const next = tabs.filter((_, i) => i !== from);
  next.splice(to, 0, tabs[from]);
  return next;
}

export function togglePin<T extends TabLike>(tabs: T[], id: string): T[] {
  return pinnedFirst(tabs.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)));
}

/** Ids a close action removes. "self" always closes the anchor; bulk modes spare pinned tabs. */
export function idsToClose(tabs: TabLike[], anchorId: string, mode: CloseMode): string[] {
  if (mode === "self") return tabs.some((t) => t.id === anchorId) ? [anchorId] : [];
  const anchor = tabs.findIndex((t) => t.id === anchorId);
  return tabs
    .filter((t, i) => {
      if (t.pinned) return false;
      if (mode === "others") return t.id !== anchorId;
      if (mode === "right") return anchor >= 0 && i > anchor;
      return true;
    })
    .map((t) => t.id);
}

/** Tab to activate after closing `closing`: nearest survivor to the right, else to the left. */
export function nextActiveId(tabs: TabLike[], activeId: string | null, closing: string[]): string | null {
  const closingSet = new Set(closing);
  if (activeId && !closingSet.has(activeId)) return activeId;
  const idx = tabs.findIndex((t) => t.id === activeId);
  const after = tabs.slice(idx + 1).find((t) => !closingSet.has(t.id));
  if (after) return after.id;
  const before = tabs.slice(0, Math.max(idx, 0)).reverse().find((t) => !closingSet.has(t.id));
  return before?.id ?? null;
}
