/**
 * LocalStorage-backed column order manager with automatic schema mismatch reset.
 */

export function makeColumnOrderKey(connId: string, table: string): string {
  return `easydatabase:column-order:${connId}:${table}`;
}

/**
 * Retrieves the saved column order for a table.
 * If the saved order doesn't match the current database structure
 * (columns added, removed, or renamed), it automatically deletes
 * the stale saved order and returns the default column list.
 */
export function getSavedColumnOrder(
  connId: string,
  table: string,
  actualColumns: string[]
): string[] {
  if (!connId || !table || actualColumns.length === 0) {
    return actualColumns;
  }

  const key = makeColumnOrderKey(connId, table);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return actualColumns;

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== actualColumns.length) {
      // Structure count mismatch: discard stale order
      localStorage.removeItem(key);
      return actualColumns;
    }

    const actualSet = new Set(actualColumns);
    const isValid = parsed.every((col) => typeof col === "string" && actualSet.has(col));

    if (!isValid) {
      // Column name mismatch (e.g. dropped/renamed column): discard stale order
      localStorage.removeItem(key);
      return actualColumns;
    }

    return parsed as string[];
  } catch {
    return actualColumns;
  }
}

/**
 * Saves a new column order to localStorage.
 */
export function saveColumnOrder(connId: string, table: string, order: string[]): void {
  if (!connId || !table || order.length === 0) return;
  try {
    localStorage.setItem(makeColumnOrderKey(connId, table), JSON.stringify(order));
  } catch {}
}

/**
 * Clears the custom column order, reverting to the default schema order.
 */
export function resetColumnOrder(connId: string, table: string): void {
  if (!connId || !table) return;
  try {
    localStorage.removeItem(makeColumnOrderKey(connId, table));
  } catch {}
}

/**
 * Immutably moves a column from sourceCol to targetCol position.
 */
export function reorderColumns(
  currentOrder: string[],
  sourceCol: string,
  targetCol: string
): string[] {
  if (sourceCol === targetCol) return currentOrder;

  const sourceIdx = currentOrder.indexOf(sourceCol);
  const targetIdx = currentOrder.indexOf(targetCol);

  if (sourceIdx === -1 || targetIdx === -1) return currentOrder;

  const next = [...currentOrder];
  const [removed] = next.splice(sourceIdx, 1);
  next.splice(targetIdx, 0, removed);
  return next;
}

/**
 * Moves a column up by one position in the order list.
 */
export function moveColumnUp(currentOrder: string[], col: string): string[] {
  const idx = currentOrder.indexOf(col);
  if (idx <= 0) return currentOrder;
  const next = [...currentOrder];
  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
  return next;
}

/**
 * Moves a column down by one position in the order list.
 */
export function moveColumnDown(currentOrder: string[], col: string): string[] {
  const idx = currentOrder.indexOf(col);
  if (idx === -1 || idx >= currentOrder.length - 1) return currentOrder;
  const next = [...currentOrder];
  [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
  return next;
}

/**
 * Moves a column to a specific index position.
 */
export function moveColumnToPosition(
  currentOrder: string[],
  col: string,
  targetIdx: number
): string[] {
  const sourceIdx = currentOrder.indexOf(col);
  if (sourceIdx === -1) return currentOrder;
  const clamped = Math.max(0, Math.min(targetIdx, currentOrder.length - 1));
  if (clamped === sourceIdx) return currentOrder;

  const next = [...currentOrder];
  const [removed] = next.splice(sourceIdx, 1);
  next.splice(clamped, 0, removed);
  return next;
}

export const MAX_PINNED_COLUMNS = 5;

export type ColumnColorId = "blue" | "emerald" | "amber" | "rose" | "purple";
export type ColumnColorLabelKey = "colorBlue" | "colorEmerald" | "colorAmber" | "colorRose" | "colorPurple";

export interface ColumnColorDef {
  id: ColumnColorId;
  labelKey: ColumnColorLabelKey;
  dotClass: string;
  tintVar: string;
  headerBorderClass: string;
  headerBgClass: string;
  cellBgClass: string;
  cellBorderClass: string;
}

export const COLUMN_COLORS: ColumnColorDef[] = [
  {
    id: "blue",
    labelKey: "colorBlue",
    dotClass: "bg-accent",
    tintVar: "var(--accent)",
    headerBorderClass: "border-t-[3px] border-t-accent",
    headerBgClass: "bg-[color-mix(in_srgb,var(--surface)_90%,var(--accent))]",
    cellBgClass: "bg-accent/[0.04]",
    cellBorderClass: "border-l-2 border-l-accent/60",
  },
  {
    id: "emerald",
    labelKey: "colorEmerald",
    dotClass: "bg-ok",
    tintVar: "var(--success)",
    headerBorderClass: "border-t-[3px] border-t-ok",
    headerBgClass: "bg-[color-mix(in_srgb,var(--surface)_90%,var(--success))]",
    cellBgClass: "bg-ok/[0.04]",
    cellBorderClass: "border-l-2 border-l-ok/60",
  },
  {
    id: "amber",
    labelKey: "colorAmber",
    dotClass: "bg-warn",
    tintVar: "var(--warning)",
    headerBorderClass: "border-t-[3px] border-t-warn",
    headerBgClass: "bg-[color-mix(in_srgb,var(--surface)_90%,var(--warning))]",
    cellBgClass: "bg-warn/[0.04]",
    cellBorderClass: "border-l-2 border-l-warn/60",
  },
  {
    id: "rose",
    labelKey: "colorRose",
    dotClass: "bg-danger",
    tintVar: "var(--destructive)",
    headerBorderClass: "border-t-[3px] border-t-danger",
    headerBgClass: "bg-[color-mix(in_srgb,var(--surface)_90%,var(--destructive))]",
    cellBgClass: "bg-danger/[0.04]",
    cellBorderClass: "border-l-2 border-l-danger/60",
  },
  {
    id: "purple",
    labelKey: "colorPurple",
    dotClass: "bg-[var(--syntax-keyword)]",
    tintVar: "var(--syntax-keyword)",
    headerBorderClass: "border-t-[3px] border-t-[var(--syntax-keyword)]",
    headerBgClass: "bg-[color-mix(in_srgb,var(--surface)_90%,var(--syntax-keyword))]",
    cellBgClass: "bg-[color-mix(in_srgb,var(--syntax-keyword)_4%,transparent)]",
    cellBorderClass: "border-l-2 border-l-[color-mix(in_srgb,var(--syntax-keyword)_60%,transparent)]",
  },
];

export function makePinnedColumnsKey(connId: string, table: string): string {
  return `easydatabase:pinned-cols:${connId}:${table}`;
}

export function makeColumnColorsKey(connId: string, table: string): string {
  return `easydatabase:col-colors:${connId}:${table}`;
}

/**
 * Retrieves list of pinned column names for a table (capped at MAX_PINNED_COLUMNS).
 */
export function getPinnedColumns(
  connId: string,
  table: string,
  actualColumns: string[]
): string[] {
  if (!connId || !table || actualColumns.length === 0) return [];
  const key = makePinnedColumnsKey(connId, table);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const validSet = new Set(actualColumns);
    return parsed.filter((c): c is string => typeof c === "string" && validSet.has(c)).slice(0, MAX_PINNED_COLUMNS);
  } catch {
    return [];
  }
}

/**
 * Saves list of pinned column names to localStorage.
 */
export function savePinnedColumns(connId: string, table: string, pinned: string[]): void {
  if (!connId || !table) return;
  try {
    const clamped = pinned.slice(0, MAX_PINNED_COLUMNS);
    localStorage.setItem(makePinnedColumnsKey(connId, table), JSON.stringify(clamped));
  } catch {}
}

/**
 * Toggles pin status for a column. Returns { pinned, error }.
 */
export function togglePinnedColumn(
  connId: string,
  table: string,
  col: string,
  actualColumns: string[],
  maxPinned: number = MAX_PINNED_COLUMNS
): { pinned: string[]; error?: "LIMIT_REACHED" } {
  const current = getPinnedColumns(connId, table, actualColumns);
  const isPinned = current.includes(col);
  if (isPinned) {
    const next = current.filter((c) => c !== col);
    savePinnedColumns(connId, table, next);
    return { pinned: next };
  }
  if (current.length >= maxPinned) {
    return { pinned: current, error: "LIMIT_REACHED" };
  }
  const next = [...current, col];
  savePinnedColumns(connId, table, next);
  return { pinned: next };
}

/**
 * Retrieves color mapping for columns: { [columnName]: colorId }.
 */
export function getColumnColors(
  connId: string,
  table: string,
  actualColumns: string[]
): Record<string, string> {
  if (!connId || !table || actualColumns.length === 0) return {};
  const key = makeColumnColorsKey(connId, table);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const validSet = new Set(actualColumns);
    const result: Record<string, string> = {};
    for (const [col, color] of Object.entries(parsed)) {
      if (validSet.has(col) && typeof color === "string") {
        result[col] = color;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Saves color mapping for columns to localStorage.
 */
export function saveColumnColors(
  connId: string,
  table: string,
  colors: Record<string, string>
): void {
  if (!connId || !table) return;
  try {
    localStorage.setItem(makeColumnColorsKey(connId, table), JSON.stringify(colors));
  } catch {}
}

/**
 * Sets or removes color for a specific column.
 */
export function setColumnColor(
  connId: string,
  table: string,
  col: string,
  color: string | null,
  actualColumns: string[]
): Record<string, string> {
  const current = getColumnColors(connId, table, actualColumns);
  if (!color) {
    delete current[col];
  } else {
    current[col] = color;
  }
  saveColumnColors(connId, table, current);
  return current;
}

/**
 * Clears pinned columns and colors.
 */
export function resetPinnedAndColors(connId: string, table: string): void {
  if (!connId || !table) return;
  try {
    localStorage.removeItem(makePinnedColumnsKey(connId, table));
    localStorage.removeItem(makeColumnColorsKey(connId, table));
  } catch {}
}

