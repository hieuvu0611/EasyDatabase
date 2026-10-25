import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useLayoutStore } from "../../stores/layoutStore";
import { currentEgressPolicy, findBlockedReference, isTableAllowed } from "../../lib/egressPolicy";
import {
  useAgentContextStore,
  type AgentContextKind,
  type AgentContextSnapshot,
} from "./agentContextStore";

const MAX_SHARED_SQL_CHARS = 4000;
const MAX_SHARED_PKS = 20;

interface ShareInput {
  kind: AgentContextKind;
  objectId: string;
  connId: string;
  title: string;
  summary: string;
  /** Table the snapshot is about, if any (checked against the privacy settings). */
  table?: string;
}

export type ShareResult = { ok: true } | { ok: false; blockedTable: string };

/** Current workspace data version of an object (0 until something bumps it). */
export function currentObjectVersion(objectId: string): number {
  return useWorkspaceStore.getState().dataVersions.get(objectId) ?? 0;
}

/**
 * Shares a snapshot with the agent and opens the agent panel. Refuses text that
 * mentions a table hidden from AI in the privacy settings.
 */
export function shareWithAgent(input: ShareInput): ShareResult {
  const policy = currentEgressPolicy();
  if (input.table && !isTableAllowed(policy, input.table)) {
    return { ok: false, blockedTable: input.table };
  }
  const blocked = findBlockedReference(policy, `${input.title}\n${input.summary}`);
  if (blocked) return { ok: false, blockedTable: blocked };

  const snapshot: AgentContextSnapshot = {
    id: `ctx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    kind: input.kind,
    objectId: input.objectId,
    connId: input.connId,
    version: currentObjectVersion(input.objectId),
    title: input.title,
    summary: input.summary,
  };
  useAgentContextStore.getState().share(snapshot);
  useLayoutStore.getState().setAgentPanelOpen(true);
  return { ok: true };
}

export function describeSql(sql: string): string {
  return sql.trim().slice(0, MAX_SHARED_SQL_CHARS);
}

interface GridSelectionInput {
  table: string;
  pkColumn: string | null;
  pkValues: ReadonlyArray<string>;
  selectedCount: number;
  filter: string;
  orderBy: string;
  /** True when the privacy setting forbids sharing row data (primary keys are data). */
  withholdKeys?: boolean;
}

/** Row identity only (primary keys), never row contents. */
export function describeGridSelection(i: GridSelectionInput): string {
  const lines = [`Table: ${i.table}`, `Selected rows: ${i.selectedCount}`];
  if (i.withholdKeys) {
    lines.push("Primary key values: withheld (privacy setting)");
  } else if (i.pkColumn) {
    const shown = i.pkValues.slice(0, MAX_SHARED_PKS);
    const more = i.pkValues.length - shown.length;
    lines.push(`Primary key (${i.pkColumn}): ${shown.join(", ")}${more > 0 ? ` … +${more} more` : ""}`);
  } else {
    lines.push("Primary key: none (rows cannot be addressed safely)");
  }
  if (i.filter.trim()) lines.push(`Filter: ${i.filter.trim()}`);
  if (i.orderBy.trim()) lines.push(`Order by: ${i.orderBy.trim()}`);
  return lines.join("\n");
}

/** Formats shared snapshots as the block appended to the agent's workspace context. */
export function formatSharedContext(shared: ReadonlyArray<AgentContextSnapshot>): string | null {
  if (shared.length === 0) return null;
  return shared
    .map((s) => `User-shared context — ${s.title} (object ${s.objectId}, version ${s.version}):\n${s.summary}`)
    .join("\n\n");
}

/** Returns the first shared snapshot whose object changed since it was shared, if any. */
export function findStaleSnapshot(
  refs: ReadonlyArray<{ title: string; objectId: string; version: number }>
): { title: string; shared: number; current: number } | null {
  for (const r of refs) {
    const current = currentObjectVersion(r.objectId);
    if (current !== r.version) return { title: r.title, shared: r.version, current };
  }
  return null;
}
