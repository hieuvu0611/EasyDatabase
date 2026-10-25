import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { ConnectionMeta } from "../../shared/types";

export interface ContextInputs {
  activeObjectConnId: string | null;
  activeConnectionId: string | null;
  activeConnIds: readonly string[];
}

/** The connection the user is "in": active tab → last focused → first connected. Never an unconnected one. */
export function resolveContextConnId({ activeObjectConnId, activeConnectionId, activeConnIds }: ContextInputs): string | null {
  const isActive = (id: string | null): id is string => id !== null && activeConnIds.includes(id);
  if (isActive(activeObjectConnId)) return activeObjectConnId;
  if (isActive(activeConnectionId)) return activeConnectionId;
  return activeConnIds[0] ?? null;
}

export function getContextConnection(): ConnectionMeta | null {
  const ws = useWorkspaceStore.getState();
  const cs = useConnectionStore.getState();
  const activeObj = ws.openObjects.find((o) => o.id === ws.activeObjectId);
  const id = resolveContextConnId({
    activeObjectConnId: activeObj?.connId ?? null,
    activeConnectionId: cs.activeConnectionId,
    activeConnIds: cs.activeConnections.map((c) => c.id),
  });
  return cs.activeConnections.find((c) => c.id === id) ?? null;
}

/** Throws `message` (shown as a toast) when nothing is connected. */
export function requireContextConnection(message: string): ConnectionMeta {
  const conn = getContextConnection();
  if (!conn) throw new Error(message);
  return conn;
}
