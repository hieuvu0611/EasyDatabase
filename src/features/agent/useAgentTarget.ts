import { useEffect, useMemo, useState } from "react";
import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { listTables } from "../explorer/schemaApi";
import type { Env } from "../../shared/ds";

/**
 * Resolves which connection / object the agent acts on.
 * Priority: connection picked explicitly in the composer, then the active tab's
 * connection, then the active connection, then the first open one.
 */
export function useAgentTarget(pickedConnId: string | null) {
  const { activeConnections, activeConnectionId, savedConnections } = useConnectionStore();
  const openObjects = useWorkspaceStore((s) => s.openObjects);
  const activeObjectId = useWorkspaceStore((s) => s.activeObjectId);
  const [knownTables, setKnownTables] = useState<string[]>([]);

  const activeObj = useMemo(
    () => openObjects.find((o) => o.id === activeObjectId) ?? null,
    [openObjects, activeObjectId]
  );

  const activeConn = useMemo(() => {
    const pick = (id: string | null | undefined) =>
      id ? activeConnections.find((c) => c.id === id) ?? null : null;
    return (
      pick(pickedConnId) ??
      pick(activeObj?.connId) ??
      pick(activeConnectionId) ??
      activeConnections[0] ??
      null
    );
  }, [pickedConnId, activeObj, activeConnections, activeConnectionId]);

  const savedConn = useMemo(
    () => (activeConn ? savedConnections.find((c) => c.id === activeConn.id) ?? null : null),
    [activeConn, savedConnections]
  );

  // The active tab only counts as context when it belongs to the targeted connection.
  const targetObj = activeObj && activeObj.connId === activeConn?.id ? activeObj : null;
  const env: Env = (savedConn?.advanced?.environment_tag as Env | undefined) ?? "development";
  const isPostgres = activeConn?.db_type === "postgres";
  const database = isPostgres
    ? savedConn?.database || null
    : targetObj?.database || savedConn?.database || null;
  const namespace = isPostgres
    ? targetObj?.database || "public"
    : targetObj?.database || savedConn?.database || null;

  useEffect(() => {
    if (!activeConn?.id) {
      setKnownTables([]);
      return;
    }
    let cancelled = false;
    const ns = targetObj?.database?.trim() || undefined;
    Promise.resolve(ns ? listTables(activeConn.id, ns) : listTables(activeConn.id))
      .then((tables) => {
        if (!cancelled && Array.isArray(tables)) setKnownTables(tables.map((tb) => tb.name));
      })
      .catch(() => { if (!cancelled) setKnownTables([]); });
    return () => { cancelled = true; };
  }, [activeConn?.id, targetObj?.database]);

  return {
    activeConnections,
    activeConn,
    savedConn,
    activeObj: targetObj,
    env,
    database,
    namespace,
    knownTables,
  };
}
