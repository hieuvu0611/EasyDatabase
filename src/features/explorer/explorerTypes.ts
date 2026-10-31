import type { ConnectionConfig, TableInfo } from "../../shared/types";

/** Every explorer row action. The same set feeds the context menu and the row `⋯` button. */
export interface ExplorerActions {
  toggleConn: (conn: ConnectionConfig) => void;
  connect: (id: string) => void;
  disconnect: (id: string) => void;
  edit?: (conn: ConnectionConfig) => void;
  moveToGroup: (conn: ConnectionConfig) => void;
  requestDelete: (conn: ConnectionConfig) => void;
  refreshConn: (conn: ConnectionConfig) => void;
  refreshDb: (connId: string, db: string) => void;
  toggleDb: (connId: string, db: string) => void;
  openConsole: (conn: ConnectionConfig, db?: string) => void;
  openEr: (conn: ConnectionConfig, db?: string) => void;
  openCompare: (conn: ConnectionConfig) => void;
  openTable: (connId: string, engine: string, tableName: string, db?: string) => void;
  copyName: (name: string, message: "table" | "database") => void;
  exportData: (connId: string, namespace: string | undefined, initialTable?: string) => void;
  importData: (connId: string, tableName: string, db?: string, engine?: string) => void;
  backup: (connId: string, engine: string, dbName?: string) => void;
  restore: (connId: string, engine: string, dbName?: string) => void;
  checkpoints: (connId: string, engine: string, namespace: string) => void;
  clearTable: (objId: string, connId: string, engine: string, tableName: string, db?: string) => void;
  dropTable: (objId: string, connId: string, engine: string, tableName: string, db?: string) => void;
}

/** Loaded explorer data + transient UI state for one connection subtree. */
export interface ExplorerNodeState {
  isActive: boolean;
  isOpen: boolean;
  isBusy: boolean;
  error?: string;
  isLoadingChildren: boolean;
  databases?: string[];
  tables: Record<string, TableInfo[]>;
  /** Table-list keys whose listing was capped by the engine. */
  truncatedKeys: Set<string>;
  openDbs: Set<string>;
  dbBusy: string | null;
  activeObjectId: string | null;
}
