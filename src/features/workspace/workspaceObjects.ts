import type { DbType } from "../../shared/types";
import type { OpenObject } from "../../stores/workspaceStore";

/** Minimal connection identity needed to build a workspace tab. */
export interface ConnRef {
  id: string;
  db_type: DbType;
}

/**
 * Single source of truth for workspace tab ids. Explorer and the command
 * palette must open the *same* tab for the same object, so ids live here.
 */
export function tableObject(conn: ConnRef, table: string, namespace?: string): OpenObject {
  return {
    id: namespace ? `${conn.id}:${namespace}:${table}` : `${conn.id}:${table}`,
    connId: conn.id,
    table,
    label: table,
    engine: conn.db_type,
    database: namespace,
  };
}

export function consoleObject(conn: ConnRef, label: string, namespace?: string): OpenObject {
  const ns = namespace ?? (conn.db_type === "postgres" ? "public" : "default");
  return {
    id: `console:${conn.id}:${ns}`,
    connId: conn.id,
    table: "",
    label,
    engine: conn.db_type,
    type: "sql-console",
    ...(namespace ? { database: namespace } : {}),
  };
}

export interface TabConnectionInfo {
  id: string;
  name: string;
  database?: string;
  host?: string;
  port?: number;
  environment?: string;
  color?: string;
}

/**
 * Computes a disambiguating context badge for an open workspace tab so tables
 * with identical names across different schemas, databases, or connections are
 * always clearly distinguishable on the tab bar.
 */
export function getTabContextBadge(
  object: OpenObject,
  openObjects: OpenObject[],
  connections: TabConnectionInfo[],
  activeConnectionCount = 0,
): string | null {
  const conn = connections.find((c) => c.id === object.connId);
  const db = object.database || conn?.database || "";
  const rawConnName = conn?.name || "";

  const hasDuplicateConnName =
    rawConnName !== "" &&
    connections.filter((c) => c.name === rawConnName).length > 1;

  const connQualifier = conn?.host
    ? conn.port
      ? `${conn.host}:${conn.port}`
      : conn.host
    : conn?.environment || (conn ? conn.id.slice(0, 6) : "");

  const connDisplay =
    hasDuplicateConnName && connQualifier
      ? `${rawConnName} (${connQualifier})`
      : rawConnName;

  const uniqueOpenConnIds = new Set(openObjects.map((o) => o.connId));
  const sameLabelDiffConn = openObjects.some(
    (o) => o.id !== object.id && o.label === object.label && o.connId !== object.connId,
  );
  const isMultiConn =
    uniqueOpenConnIds.size > 1 || activeConnectionCount > 1 || sameLabelDiffConn;

  const isTableTab = !object.type || object.type === "table";

  if (isTableTab) {
    if (isMultiConn) {
      if (connDisplay && db && connDisplay !== db) {
        return `${connDisplay} · ${db}`;
      }
      return connDisplay || db || null;
    }
    return db || connDisplay || null;
  }

  // Non-table tabs (sql-console, er-diagram, compare-sync)
  const parts: string[] = [];
  if (isMultiConn && connDisplay && !object.label.includes(connDisplay)) {
    parts.push(connDisplay);
  }
  if (db && !object.label.includes(db) && db !== connDisplay) {
    parts.push(db);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function erObject(conn: ConnRef, label: string, namespace?: string, fallbackDatabase?: string): OpenObject {
  const scope = namespace?.trim() ||
    (conn.db_type === "postgres" ? "public" : fallbackDatabase?.trim() || undefined);
  return {
    id: scope ? `er:${conn.id}:${scope}` : `er:${conn.id}`,
    connId: conn.id,
    table: "",
    label,
    engine: conn.db_type,
    type: "er-diagram",
    database: scope,
  };
}

export function compareObject(conn: ConnRef, label: string): OpenObject {
  return { id: `compare:${conn.id}`, connId: conn.id, table: "", label, engine: conn.db_type, type: "compare-sync" };
}
