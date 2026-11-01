import { create } from "zustand";
import { listCatalog } from "../explorer/schemaApi";
import type { CatalogEntry } from "../../shared/types";

export const CATALOG_TTL_MS = 5 * 60_000;

export interface CatalogSnapshot {
  status: "loading" | "ready" | "error";
  entries: CatalogEntry[];
  error: string | null;
  fetchedAt: number;
}

export function needsCatalogLoad(snap: CatalogSnapshot | undefined, now: number): boolean {
  if (!snap) return true;
  if (snap.status === "loading") return false;
  if (snap.status === "error") return true;
  return now - snap.fetchedAt > CATALOG_TTL_MS;
}

interface CatalogState {
  snapshots: Record<string, CatalogSnapshot>;
  /** Load the catalog for a connection unless a fresh copy is cached. */
  ensure: (connId: string, force?: boolean) => Promise<void>;
  /** Remove cached catalog entries when a connection is closed or modified. */
  evict: (connId: string) => void;
}

export const useCatalogStore = create<CatalogState>((set, get) => ({
  snapshots: {},
  ensure: async (connId, force = false) => {
    const current = get().snapshots[connId];
    if (current?.status === "loading") return;
    if (!force && !needsCatalogLoad(current, Date.now())) return;
    const put = (snap: CatalogSnapshot) => set((s) => ({ snapshots: { ...s.snapshots, [connId]: snap } }));
    const previous = { entries: current?.entries ?? [], fetchedAt: current?.fetchedAt ?? 0 };
    put({ status: "loading", error: null, ...previous });
    try {
      put({ status: "ready", entries: await listCatalog(connId), error: null, fetchedAt: Date.now() });
    } catch (e) {
      put({ status: "error", error: String(e), ...previous });
    }
  },
  evict: (connId) =>
    set((s) => {
      if (!(connId in s.snapshots)) return s;
      const next = { ...s.snapshots };
      delete next[connId];
      return { snapshots: next };
    }),
}));
