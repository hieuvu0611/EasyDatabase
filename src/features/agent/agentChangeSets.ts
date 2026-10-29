import {
  applyRowChanges,
  previewRowChanges,
  type ChangeSetPreview,
  type RowChangeRequest,
} from "../explorer/schemaApi";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { currentEgressPolicy, isTableAllowed } from "../../lib/egressPolicy";
import type { AgentToolCall } from "./agentTypes";

type Outcome = {
  status: "completed" | "error";
  resultSummary: string;
  llmFeedback: string;
  queryResult?: AgentToolCall["queryResult"];
};

/** Previews seen in this session, so an approval card can show what the token would change. */
const previews = new Map<string, ChangeSetPreview>();

export function getChangeSetPreview(token: unknown): ChangeSetPreview | null {
  return typeof token === "string" ? (previews.get(token) ?? null) : null;
}

/** One row per changed column: pk, column, before, after (what the card and the model both read). */
export function flattenPreview(preview: ChangeSetPreview): { columns: string[]; rows: unknown[][] } {
  return {
    columns: [preview.pk_column, "column", "before", "after"],
    rows: preview.rows.flatMap((diff) =>
      Object.keys(diff.after).map((col) => [diff.pk_value, col, diff.before[col] ?? null, diff.after[col]])
    ),
  };
}

function fail(message: string): Outcome {
  return { status: "error", resultSummary: message, llmFeedback: `Error: ${message}` };
}

/** Reads the current rows and previews the change; writes nothing. */
export async function proposeRowChanges(
  connId: string,
  args: Record<string, unknown>,
  namespace?: string
): Promise<Outcome> {
  const resolvedNamespace =
    typeof args.namespace === "string" && args.namespace.trim()
      ? args.namespace.trim()
      : typeof args.schema === "string" && args.schema.trim()
        ? args.schema.trim()
        : namespace?.trim() || undefined;
  const request: RowChangeRequest = {
    table: args.table as string,
    pk_column: args.pk_column as string,
    changes: args.changes as RowChangeRequest["changes"],
    ...(resolvedNamespace ? { namespace: resolvedNamespace } : {}),
  };
  if (!isTableAllowed(currentEgressPolicy(), request.table)) {
    throw new Error(`Table "${request.table}" is hidden from the agent by the AI privacy settings.`);
  }
  const preview = await previewRowChanges(connId, request);
  previews.set(preview.token, preview);

  const flat = flattenPreview(preview);
  const counts = {
    rows_to_change: preview.rows.length,
    unchanged: preview.unchanged_pks.length,
    missing: preview.missing_pks.length,
  };
  if (preview.rows.length === 0) {
    return {
      status: "completed",
      resultSummary: "Nothing to change",
      llmFeedback: JSON.stringify({ ...counts, note: "No row would change; there is nothing to apply." }),
    };
  }
  const shareRows = currentEgressPolicy().allowRowSamples;
  return {
    status: "completed",
    resultSummary: `${preview.rows.length} row(s) would change`,
    queryResult: { ...flat, rowCount: flat.rows.length, durationMs: 0 },
    llmFeedback: JSON.stringify({
      token: preview.token,
      ...counts,
      changed_columns: [...new Set(flat.rows.map((r) => r[1]))],
      ...(shareRows ? { diff: flat.rows.slice(0, 50) } : { diff_withheld: "Row data is not shared with the AI (privacy setting)." }),
      next: "Call apply_row_changes with this token; the user must approve it.",
    }),
  };
}

/** Applies a previewed change set; fails without writing when a row drifted since the preview. */
export async function applyPreviewedChanges(connId: string, args: Record<string, unknown>): Promise<Outcome> {
  const token = typeof args.token === "string" ? args.token : "";
  if (!token) return fail("Missing `token` argument.");
  const result = await applyRowChanges(connId, token);
  previews.delete(token);

  const ws = useWorkspaceStore.getState();
  ws.openObjects.forEach((obj) => {
    if (obj.connId === connId) ws.bumpDataVersion(obj.id);
  });
  const note = result.verified
    ? "Re-reading the rows confirmed every new value."
    : `NOT verified: ${result.mismatches.length} row(s) do not hold the applied values; check before reporting success.`;
  return {
    status: "completed",
    resultSummary: `${result.rows_applied} row(s) updated${result.verified ? " (verified)" : " (unverified)"}`,
    llmFeedback: JSON.stringify({ rows_applied: result.rows_applied, verified: result.verified, note }),
  };
}
