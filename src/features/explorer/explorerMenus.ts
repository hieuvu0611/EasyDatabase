import type { MenuEntry } from "../../shared/ds";
import type { TranslationKey } from "../../lib/i18n/mapping";
import type { ConnectionConfig } from "../../shared/types";
import type { ExplorerActions } from "./explorerTypes";
import { hasDatabaseLevel } from "../connection/engineMeta";

type T = (key: TranslationKey) => string;

const SEP: MenuEntry = { separator: true };

/** Open | Manage | Data | Disconnect | Delete (danger last). */
export function buildConnectionMenu(conn: ConnectionConfig, isActive: boolean, a: ExplorerActions, t: T): MenuEntry[] {
  const isRedis = conn.db_type === "redis";
  const manage: MenuEntry[] = [
    ...(a.edit ? [{ label: t("editConnAction"), icon: "pencil", onSelect: () => a.edit?.(conn) } as MenuEntry] : []),
    { label: t("moveToGroup"), icon: "folder", onSelect: () => a.moveToGroup(conn) },
    ...(isActive ? [{ label: t("refreshAction"), icon: "refresh", onSelect: () => a.refreshConn(conn) } as MenuEntry] : []),
  ];
  const del: MenuEntry = { label: t("deleteAction"), icon: "trash", danger: true, onSelect: () => a.requestDelete(conn) };

  if (!isActive) {
    return [
      { label: t("connectAction"), icon: "plug", onSelect: () => a.connect(conn.id) },
      SEP,
      { heading: t("exSectionManage") },
      ...manage,
      SEP,
      del,
    ];
  }
  const data: MenuEntry[] = isRedis ? [] : [
    SEP,
    { heading: t("exSectionData") },
    ...(!hasDatabaseLevel(conn.db_type) ? [{ label: t("exportTablesAction"), icon: "download", onSelect: () => a.exportData(conn.id, undefined) } as MenuEntry] : []),
    { label: t("backupAction"), icon: "download", onSelect: () => a.backup(conn.id, conn.db_type) },
    { label: t("restoreBackupAction"), icon: "upload", onSelect: () => a.restore(conn.id, conn.db_type) },
  ];
  return [
    { heading: t("exSectionOpen") },
    { label: t("consoleAction"), icon: "terminal", onSelect: () => a.openConsole(conn) },
    { label: t("erDiagramAction"), icon: "git-fork", onSelect: () => a.openEr(conn) },
    { label: t("cmdCompareSync"), icon: "arrow-lr", onSelect: () => a.openCompare(conn) },
    SEP,
    { heading: t("exSectionManage") },
    ...manage,
    ...data,
    SEP,
    { label: t("disconnectAction"), icon: "log-out", onSelect: () => a.disconnect(conn.id) },
    del,
  ];
}

/** Database (Mongo/Redis) or schema (Postgres) node menu. */
export function buildDatabaseMenu(conn: ConnectionConfig, db: string, a: ExplorerActions, t: T): MenuEntry[] {
  const isPg = conn.db_type === "postgres";
  const isRedis = conn.db_type === "redis";
  return [
    { heading: t("exSectionOpen") },
    { label: t("consoleAction"), icon: "terminal", onSelect: () => a.openConsole(conn, db) },
    { label: t("erDiagramAction"), icon: "git-fork", onSelect: () => a.openEr(conn, db) },
    SEP,
    { heading: t("exSectionManage") },
    { label: t("refreshAction"), icon: "refresh", onSelect: () => a.refreshDb(conn.id, db) },
    { label: t("copyNameAction"), icon: "copy", onSelect: () => a.copyName(db, "database") },
    SEP,
    { heading: t("exSectionData") },
    ...(!isRedis ? [{ label: t("exportTablesAction"), icon: "download", onSelect: () => a.exportData(conn.id, db) } as MenuEntry] : []),
    { label: isPg ? t("backupSchemaAction") : t("backupAction"), icon: "download", onSelect: () => a.backup(conn.id, conn.db_type, db) },
    { label: isPg ? t("restoreSchemaAction") : t("restoreBackupAction"), icon: "upload", onSelect: () => a.restore(conn.id, conn.db_type, db) },
    ...(!isRedis ? [{ label: t("checkpointsAction"), icon: "history", onSelect: () => a.checkpoints(conn.id, conn.db_type, db) } as MenuEntry] : []),
  ];
}

export function buildTableMenu(
  p: { objId: string; connId: string; engine: string; tableName: string; db?: string },
  a: ExplorerActions,
  t: T,
): MenuEntry[] {
  const isRedis = p.engine === "redis";
  const dropLabel = isRedis ? t("deleteKeyAction") : p.engine === "mongodb" ? t("dropCollectionAction") : t("dropTableAction");
  return [
    { label: t("openAction"), icon: "table", onSelect: () => a.openTable(p.connId, p.engine, p.tableName, p.db) },
    { label: t("copyNameAction"), icon: "copy", onSelect: () => a.copyName(p.tableName, "table") },
    ...(!isRedis ? [
      SEP,
      { heading: t("exSectionData") },
      { label: t("importDataAction"), icon: "upload", onSelect: () => a.importData(p.connId, p.tableName, p.db, p.engine) } as MenuEntry,
      { label: t("exportDataAction"), icon: "download", onSelect: () => a.exportData(p.connId, p.db, p.tableName) } as MenuEntry,
      SEP,
      { label: t("clearDataAction"), icon: "trash", danger: true, onSelect: () => a.clearTable(p.objId, p.connId, p.engine, p.tableName, p.db) } as MenuEntry,
    ] : [SEP]),
    { label: dropLabel, icon: "trash", danger: true, onSelect: () => a.dropTable(p.objId, p.connId, p.engine, p.tableName, p.db) },
  ];
}
