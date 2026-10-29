import { useConnectionStore } from "../connection/connectionStore";
import type { DbType } from "../../shared/types";
import type { AgentActionTarget } from "./agentTypes";

interface TargetInput {
  connId?: string | null;
  dbType?: DbType | string | null;
  database?: string | null;
  schema?: string | null;
}

/**
 * Snapshots the connection an action is proposed against. Returns null when the
 * request has no connection (workspace-only tools still work without one).
 */
export function buildActionTarget(input: TargetInput): AgentActionTarget | null {
  const connId = input.connId?.trim();
  if (!connId) return null;
  const { activeConnections, savedConnections } = useConnectionStore.getState();
  const active = activeConnections.find((c) => c.id === connId);
  const saved = savedConnections.find((c) => c.id === connId);
  return {
    connId,
    dbType: (input.dbType as DbType) || active?.db_type || "postgres",
    database: input.database ?? null,
    schema: input.schema ?? null,
    environment: saved?.advanced?.environment_tag ?? "development",
    connName: active?.name ?? saved?.name ?? connId,
  };
}

/** Stable key order so equal arguments always serialize identically. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** cyrb53: small non-cryptographic hash, enough to detect a proposal edited after it was shown. */
function cyrb53(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

export function computeActionDigest(
  name: string,
  args: Record<string, unknown>,
  target: AgentActionTarget | null
): string {
  return cyrb53(canonicalJson({ name, args, target }));
}
