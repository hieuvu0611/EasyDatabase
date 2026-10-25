import { create } from "zustand";
import type { DbType } from "../shared/types";
import { moveTab, togglePin, nextActiveId } from "../shared/ui/tabs/tabOps";
import { useDataGridStore } from "../features/object-view/dataGridStore";

/** What an open table shows: a data view (table/tree/text) or a schema view. */
export type ObjectViewKind = "table" | "tree" | "text" | "structure" | "indexes" | "ddl";

export interface OpenObject {
  id: string;          // unique key, e.g. "conn1:users"
  connId: string;      // active connection id (= conn_id for schema/query commands)
  table: string;       // raw table/collection name for backend calls
  label: string;       // display name
  engine: DbType;
  database?: string;   // database scope
  type?: "table" | "er-diagram" | "sql-console" | "compare-sync";
  pinned?: boolean;
}

export interface PendingConsoleSql {
  sql: string;
  title?: string;
  /** When set, the console runs the SQL itself (read-only) and reports back under this id. */
  autoRunOperationId?: string;
  /** Connection the run was requested for; the console refuses to run elsewhere. */
  connId?: string;
}

/** What the console reports after running a statement on behalf of the agent. */
export interface ConsoleRunReceipt {
  status: "completed" | "error";
  columns: string[];
  rows: ReadonlyArray<ReadonlyArray<unknown>>;
  rowCount: number;
  durationMs: number;
  error?: string;
}

interface WorkspaceState {
  openObjects: OpenObject[];
  activeObjectId: string | null;
  pendingFilters: Map<string, string>; // objectId -> filter string
  pendingConsoleSql: Map<string, PendingConsoleSql>; // console objectId -> SQL to open in a new editor tab
  objectViews: Map<string, ObjectViewKind>; // objectId -> current view
  dataVersions: Map<string, number>; // objectId -> bumped when data changes outside the view
  consoleRunReceipts: Map<string, ConsoleRunReceipt>; // operationId -> outcome reported by the console
  postConsoleRunReceipt: (operationId: string, receipt: ConsoleRunReceipt) => void;
  openObject: (obj: OpenObject) => void;
  closeObject: (id: string) => void;
  closeObjects: (ids: string[]) => void;
  moveObject: (fromId: string, toId: string) => void;
  togglePinObject: (id: string) => void;
  setActiveObject: (id: string) => void;
  setPendingFilter: (objectId: string, filter: string) => void;
  getPendingFilter: (objectId: string) => string | undefined;
  clearPendingFilter: (objectId: string) => void;
  setPendingConsoleSql: (objectId: string, payload: PendingConsoleSql) => void;
  clearPendingConsoleSql: (objectId: string) => void;
  setObjectView: (objectId: string, view: ObjectViewKind) => void;
  bumpDataVersion: (objectId: string) => void;
  rowCounts: Map<string, number | null>; // objectId -> count
  setRowCount: (objectId: string, count: number | null) => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  openObjects: [],
  activeObjectId: null,
  pendingFilters: new Map(),
  pendingConsoleSql: new Map(),
  objectViews: new Map(),
  dataVersions: new Map(),
  consoleRunReceipts: new Map(),
  postConsoleRunReceipt: (operationId, receipt) =>
    set((state) => ({ consoleRunReceipts: new Map(state.consoleRunReceipts).set(operationId, receipt) })),
  rowCounts: new Map(),
  openObject: (obj) => {
    const exists = get().openObjects.some((o) => o.id === obj.id);
    set({
      openObjects: exists ? get().openObjects : [...get().openObjects, obj],
      activeObjectId: obj.id,
    });
  },
  closeObject: (id) => get().closeObjects([id]),
  closeObjects: (ids) => {
    if (ids.length === 0) return;
    const gridState = useDataGridStore.getState();
    ids.forEach((id) => gridState?.clearGrid?.(id));
    set((state) => {
      const drop = <V,>(map: Map<string, V>) => {
        const next = new Map(map);
        ids.forEach((id) => next.delete(id));
        return next;
      };
      return {
        openObjects: state.openObjects.filter((o) => !ids.includes(o.id)),
        activeObjectId: nextActiveId(state.openObjects, state.activeObjectId, ids),
        pendingFilters: drop(state.pendingFilters),
        pendingConsoleSql: drop(state.pendingConsoleSql),
        objectViews: drop(state.objectViews),
        dataVersions: drop(state.dataVersions),
        rowCounts: drop(state.rowCounts),
      };
    });
  },
  moveObject: (fromId, toId) => set((state) => ({ openObjects: moveTab(state.openObjects, fromId, toId) })),
  togglePinObject: (id) => set((state) => ({ openObjects: togglePin(state.openObjects, id) })),
  setActiveObject: (id) => set({ activeObjectId: id }),
  setPendingFilter: (objectId, filter) => {
    set((state) => {
      const next = new Map(state.pendingFilters);
      next.set(objectId, filter);
      return { pendingFilters: next };
    });
  },
  getPendingFilter: (objectId) => {
    return get().pendingFilters.get(objectId);
  },
  clearPendingFilter: (objectId) => {
    set((state) => {
      const next = new Map(state.pendingFilters);
      next.delete(objectId);
      return { pendingFilters: next };
    });
  },
  setPendingConsoleSql: (objectId, payload) =>
    set((state) => ({ pendingConsoleSql: new Map(state.pendingConsoleSql).set(objectId, payload) })),
  clearPendingConsoleSql: (objectId) =>
    set((state) => {
      const next = new Map(state.pendingConsoleSql);
      next.delete(objectId);
      return { pendingConsoleSql: next };
    }),
  setObjectView: (objectId, view) => {
    set((state) => {
      const next = new Map(state.objectViews);
      next.set(objectId, view);
      return { objectViews: next };
    });
  },
  bumpDataVersion: (objectId) => {
    set((state) => {
      const next = new Map(state.dataVersions);
      next.set(objectId, (next.get(objectId) ?? 0) + 1);
      return { dataVersions: next };
    });
  },
  setRowCount: (objectId, count) => {
    set((state) => {
      const next = new Map(state.rowCounts);
      next.set(objectId, count);
      return { rowCounts: next };
    });
  },
}));

/** Current view of `object`; MongoDB collections open as a tree, SQL tables as a grid. */
export function objectViewOf(views: Map<string, ObjectViewKind>, object: OpenObject): ObjectViewKind {
  return views.get(object.id) ?? (object.engine === "mongodb" ? "tree" : "table");
}
