import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { connectConnection, disconnectConnection } from "../connection/connectionApi";
import { consoleObject } from "../workspace/workspaceObjects";
import type { ConnectionConfig, ConnectionMeta } from "../../shared/types";

/** Run an item's action; any thrown error is reported through `onError`. */
export async function runPaletteAction(action: () => void | Promise<void>, onError: (message: string) => void): Promise<void> {
  try {
    await action();
  } catch (e) {
    onError(e instanceof Error ? e.message : String(e));
  }
}

/** Open (or focus) a workspace object and make its connection the current context. */
export function focusObject(obj: OpenObject): void {
  useWorkspaceStore.getState().openObject(obj);
  useConnectionStore.getState().setActiveConnectionId(obj.connId);
}

/**
 * Put SQL into a console of `conn`: the console tab the user is looking at if it
 * belongs to `conn`, otherwise the connection's default console. Opens a new editor tab.
 */
export function openConsoleWithSql(conn: ConnectionMeta, consoleLabel: string, sql: string, title?: string): void {
  const ws = useWorkspaceStore.getState();
  const active = ws.openObjects.find((o) => o.id === ws.activeObjectId);
  const target = active?.type === "sql-console" && active.connId === conn.id ? active : consoleObject(conn, consoleLabel);
  focusObject(target);
  ws.setPendingConsoleSql(target.id, title ? { sql, title } : { sql });
}

export async function connectSaved(config: ConnectionConfig): Promise<ConnectionMeta> {
  const meta = await connectConnection(config);
  const cs = useConnectionStore.getState();
  cs.addActiveConnection(meta);
  cs.setActiveConnectionId(meta.id);
  return meta;
}

export async function disconnectActive(connId: string): Promise<void> {
  await disconnectConnection(connId);
  useConnectionStore.getState().removeActiveConnection(connId);
}
