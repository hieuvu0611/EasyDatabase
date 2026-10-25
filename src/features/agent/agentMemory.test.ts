import { describe, it, expect, vi, beforeEach } from "vitest";
import * as schemaApi from "../explorer/schemaApi";
import { executeAgentToolCall } from "./agentTools";
import { buildActiveRulesContext } from "./agentApi";
import { useConnectionStore } from "../connection/connectionStore";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";
import { computeActionDigest } from "./agentActionTarget";
import type { AgentActionTarget, AgentToolCall } from "./agentTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const target = (connId: string): AgentActionTarget => ({
  connId, dbType: "postgres", database: "app", schema: null,
  environment: "development", connName: `Conn ${connId}`,
});
const saveMemory = (t: AgentActionTarget | null): AgentToolCall => ({
  id: "m1", name: "save_memory", status: "running", target: t,
  arguments: { name: "Soft deletes", content: "orders use deleted_at, never DELETE" },
  digest: computeActionDigest(
    "save_memory",
    { name: "Soft deletes", content: "orders use deleted_at, never DELETE" },
    t
  ),
});
const rules = () => useSettingsStore.getState().settings.ai.rules ?? [];

describe("agent memory is scoped, attributed and honestly persisted", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
    useConnectionStore.setState({
      activeConnections: [
        { id: "A", name: "Conn A", db_type: "postgres" },
        { id: "B", name: "Conn B", db_type: "postgres" },
      ],
    } as never);
  });

  it("scopes a saved memory to the connection it was learned on and marks it inferred", async () => {
    vi.spyOn(schemaApi, "saveSettings").mockResolvedValue({} as never);

    const out = await executeAgentToolCall(saveMemory(target("A")));

    expect(out.status).toBe("completed");
    expect(rules()[0]).toMatchObject({
      kind: "memory", scope: "connection", connection_ids: ["A"], provenance: "inferred",
    });
    expect(rules()[0].verified_at).toBeTypeOf("number");
  });

  it("never leaks a memory from connection A into connection B", async () => {
    vi.spyOn(schemaApi, "saveSettings").mockResolvedValue({} as never);
    await executeAgentToolCall(saveMemory(target("A")));

    const forA = buildActiveRulesContext(rules(), { connId: "A", dbType: "postgres" });
    const forB = buildActiveRulesContext(rules(), { connId: "B", dbType: "postgres" });

    expect(forA).toContain("Soft deletes");
    expect(forA).toContain("agent-inferred, unconfirmed");
    expect(forB).not.toContain("Soft deletes");
  });

  it("does not report success, and rolls back, when persisting fails", async () => {
    vi.spyOn(schemaApi, "saveSettings").mockRejectedValue(new Error("disk full"));

    const out = await executeAgentToolCall(saveMemory(target("A")));

    expect(out.status).toBe("error");
    expect(out.error).toContain("not saved");
    expect(rules()).toHaveLength(0);
  });

  it("refuses to save a memory when there is no connection to scope it to", async () => {
    const save = vi.spyOn(schemaApi, "saveSettings");
    const out = await executeAgentToolCall(saveMemory(null));
    expect(out.status).toBe("error");
    expect(save).not.toHaveBeenCalled();
  });

  it("lists user-written memories before agent-inferred ones and says which wins on conflict", () => {
    const base = { kind: "memory" as const, scope: "always" as const, db_engines: [], connection_ids: [], enabled: true, updated_at: 1 };
    const ctx = buildActiveRulesContext(
      [
        { ...base, id: "i", name: "Inferred note", content: "uses soft deletes", provenance: "inferred" },
        { ...base, id: "u", name: "User note", content: "uses hard deletes", provenance: "user" },
      ],
      { connId: "A", dbType: "postgres" }
    );
    expect(ctx.indexOf("User note")).toBeLessThan(ctx.indexOf("Inferred note"));
    expect(ctx).toContain("win");
  });
});
