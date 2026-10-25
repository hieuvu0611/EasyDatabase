import { describe, it, expect, vi, beforeEach } from "vitest";
import * as schemaApi from "../explorer/schemaApi";
import { executeAgentToolCall, doesToolRequireApproval } from "./agentTools";
import { getChangeSetPreview } from "./agentChangeSets";
import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";
import { computeActionDigest } from "./agentActionTarget";
import type { AgentActionTarget, AgentToolCall } from "./agentTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const TARGET: AgentActionTarget = {
  connId: "A", dbType: "postgres", database: "app", schema: null,
  environment: "development", connName: "Orders",
};
const call = (name: string, args: Record<string, unknown>): AgentToolCall => ({
  id: "t", name, arguments: args, status: "running", target: TARGET,
  digest: computeActionDigest(name, args, TARGET),
});
const PREVIEW = {
  token: "tok-1", table: "orders", pk_column: "id",
  rows: [{ pk_value: 1, before: { status: "late" }, after: { status: "ok" } }],
  unchanged_pks: [], missing_pks: [],
};
const PROPOSE_ARGS = {
  table: "orders", pk_column: "id", changes: [{ pk_value: 1, values: { status: "ok" } }],
};

describe("structured row changes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
    useConnectionStore.setState({ activeConnections: [{ id: "A", name: "Orders", db_type: "postgres" }] } as never);
    useWorkspaceStore.setState({ openObjects: [], dataVersions: new Map() } as never);
  });

  it("previews on the target connection and exposes the diff to the user and the model", async () => {
    const preview = vi.spyOn(schemaApi, "previewRowChanges").mockResolvedValue(PREVIEW as never);

    const out = await executeAgentToolCall(call("propose_row_changes", PROPOSE_ARGS));

    expect(preview).toHaveBeenCalledWith("A", PROPOSE_ARGS);
    expect(out.status).toBe("completed");
    expect(out.queryResult?.rows).toEqual([[1, "status", "late", "ok"]]);
    expect(out.llmFeedback).toContain("tok-1");
    expect(getChangeSetPreview("tok-1")?.rows).toHaveLength(1);
  });

  it("withholds the diff values from the model when row samples are off", async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ai.send_row_samples = false;
    useSettingsStore.setState({ settings, loaded: true });
    vi.spyOn(schemaApi, "previewRowChanges").mockResolvedValue(PREVIEW as never);

    const out = await executeAgentToolCall(call("propose_row_changes", PROPOSE_ARGS));

    expect(out.llmFeedback).not.toContain("late");
    expect(out.llmFeedback).toContain("diff_withheld");
    expect(out.queryResult?.rows).toEqual([[1, "status", "late", "ok"]]); // the user still sees it
  });

  it("does not preview a table hidden from the AI", async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ai.context_blacklist_tables = ["orders"];
    useSettingsStore.setState({ settings, loaded: true });
    const preview = vi.spyOn(schemaApi, "previewRowChanges");

    const out = await executeAgentToolCall(call("propose_row_changes", PROPOSE_ARGS));

    expect(out.status).toBe("error");
    expect(preview).not.toHaveBeenCalled();
  });

  it("applies by token on the target connection, refreshes open views and reports verification", async () => {
    useWorkspaceStore.getState().openObject({ id: "A:orders", connId: "A", table: "orders", label: "orders", engine: "postgres" });
    const apply = vi.spyOn(schemaApi, "applyRowChanges").mockResolvedValue({ rows_applied: 1, verified: true, mismatches: [] });

    const out = await executeAgentToolCall(call("apply_row_changes", { token: "tok-1" }));

    expect(apply).toHaveBeenCalledWith("A", "tok-1");
    expect(out.resultSummary).toContain("verified");
    expect(useWorkspaceStore.getState().dataVersions.get("A:orders")).toBe(1);
  });

  it("flags an unverified apply so the model does not claim success", async () => {
    vi.spyOn(schemaApi, "applyRowChanges").mockResolvedValue({ rows_applied: 1, verified: false, mismatches: [1] });
    const out = await executeAgentToolCall(call("apply_row_changes", { token: "tok-1" }));
    expect(out.resultSummary).toContain("unverified");
    expect(out.llmFeedback).toContain("NOT verified");
  });

  it("reports a drifted row as an error and does not refresh views", async () => {
    vi.spyOn(schemaApi, "applyRowChanges").mockRejectedValue(new Error("Row 1 changed since the preview; no changes were applied."));
    const out = await executeAgentToolCall(call("apply_row_changes", { token: "tok-1" }));
    expect(out.status).toBe("error");
    expect(out.error).toContain("changed since the preview");
  });

  it("never auto-applies in the safe modes, but may preview freely", () => {
    expect(doesToolRequireApproval("apply_row_changes", "auto-safe")).toBe(true);
    expect(doesToolRequireApproval("apply_row_changes", "supervised")).toBe(true);
    expect(doesToolRequireApproval("propose_row_changes", "auto-safe")).toBe(false);
  });
});
