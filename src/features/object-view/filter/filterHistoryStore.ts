/**
 * LocalStorage-backed filter history per database table connection.
 */

const MAX_HISTORY_PER_TABLE = 20;

function makeKey(connId: string, table: string): string {
  return `easydatabase:filter-history:${connId}:${table}`;
}

export function getFilterHistory(connId: string, table: string): string[] {
  if (!connId || !table) return [];
  try {
    const raw = localStorage.getItem(makeKey(connId, table));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveFilterToHistory(connId: string, table: string, filter: string): string[] {
  const trimmed = filter.trim();
  if (!trimmed || !connId || !table) return getFilterHistory(connId, table);

  try {
    const current = getFilterHistory(connId, table);
    // Put trimmed at the front, remove any existing duplicate
    const next = [trimmed, ...current.filter((item) => item !== trimmed)].slice(0, MAX_HISTORY_PER_TABLE);
    localStorage.setItem(makeKey(connId, table), JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

export function removeFilterFromHistory(connId: string, table: string, filter: string): string[] {
  if (!connId || !table) return [];
  try {
    const current = getFilterHistory(connId, table);
    const next = current.filter((item) => item !== filter);
    localStorage.setItem(makeKey(connId, table), JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

export function clearFilterHistoryStorage(connId: string, table: string): void {
  if (!connId || !table) return;
  try {
    localStorage.removeItem(makeKey(connId, table));
  } catch {}
}
