import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as schemaApi from "../explorer/schemaApi";
import { executeAgentToolCall } from "./agentTools";
import { buildSafeAgentSchemaContext } from "./agentApi";
import { buildSchemaContext, buildTableListContext } from "../../lib/schemaContext";
import { useConnectionStore } from "../connection/connectionStore";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";
import * as agentApi from "./agentApi";
import { useAgentStore } from "./agentStore";
import { computeActionDigest } from "./agentActionTarget";
import type { AgentActionTarget, AgentToolCall } from "./agentTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const TARGET: AgentActionTarget = {
  connId: "conn-a", dbType: "postgres", database: "app", schema: null,
  environment: "development", connName: "Conn A",
};
const call = (name: string, args: Record<string, unknown>): AgentToolCall => ({
  id: "t", name, arguments: args, status: "running", target: TARGET,
  digest: computeActionDigest(name, args, TARGET),
});
const BLOCKED = "secret_tokens";

describe("egress policy is applied at every AI call site", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ai.context_blacklist_tables = [BLOCKED];
    useSettingsStore.setState({ settings, loaded: true });
    useConnectionStore.setState({
      activeConnections: [{ id: "conn-a", name: "Conn A", db_type: "postgres" }],
    } as never);
  });
  afterEach(() => {
    useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
  });

  it("agent initial schema omits the blocked table", async () => {
    vi.spyOn(schemaApi, "describeSchema").mockResolvedValue([
      { table_name: "users", columns: [] },
      { table_name: BLOCKED, columns: [] },
    ] as never);
    const ctx = await buildSafeAgentSchemaContext("conn-a", [BLOCKED]);
    expect(ctx).toContain("users");
    expect(ctx).not.toContain(BLOCKED);
  });

  it("keeps a stored memory that names a blocked table out of the system prompt", () => {
    const item = (id: string, content: string) => ({
      id, kind: "memory" as const, name: id, description: "", content,
      scope: "always" as const, enabled: true,
    });
    const out = agentApi.buildActiveRulesContext(
      [item("m-ok", "orders use deleted_at"), item("m-bad", `${BLOCKED} holds API keys`)] as never,
      { connId: "conn-a", dbType: "postgres" }
    );

    expect(out).toContain("orders use deleted_at");
    expect(out).not.toContain(BLOCKED);
  });

  it("list_tables feedback omits the blocked table", async () => {
    vi.spyOn(schemaApi, "listTables").mockResolvedValue([{ name: "users" }, { name: BLOCKED }] as never);
    const out = await executeAgentToolCall(call("list_tables", {}));
    expect(out.llmFeedback).toContain("users");
    expect(out.llmFeedback).not.toContain(BLOCKED);
  });

  it("describe_table refuses the blocked table without reading it", async () => {
    const describe = vi.spyOn(schemaApi, "describeTable");
    const out = await executeAgentToolCall(call("describe_table", { table: BLOCKED }));
    expect(out.status).toBe("error");
    expect(describe).not.toHaveBeenCalled();
  });

  it("run_read_query refuses SQL that mentions the blocked table", async () => {
    const run = vi.spyOn(schemaApi, "runReadOnlyQuery");
    const out = await executeAgentToolCall(call("run_read_query", { sql: `SELECT * FROM public.${BLOCKED}` }));
    expect(out.status).toBe("error");
    expect(run).not.toHaveBeenCalled();
  });

  it("execute_write_query and console auto-run refuse the blocked table too", async () => {
    const generic = vi.spyOn(schemaApi, "runQuery");
    const readOnly = vi.spyOn(schemaApi, "runReadOnlyQuery");
    const w = await executeAgentToolCall(call("execute_write_query", { sql: `DELETE FROM ${BLOCKED}` }));
    const c = await executeAgentToolCall(call("open_sql_console", { sql: `SELECT * FROM ${BLOCKED}`, auto_run: true }));
    expect(w.status).toBe("error");
    expect(c.status).toBe("error");
    expect(generic).not.toHaveBeenCalled();
    expect(readOnly).not.toHaveBeenCalled();
  });

  it("save_memory refuses to persist text that mentions the blocked table", async () => {
    const out = await executeAgentToolCall(call("save_memory", { name: "note", content: `${BLOCKED} holds API keys` }));
    expect(out.status).toBe("error");
    expect(useSettingsStore.getState().settings.ai.rules ?? []).toHaveLength(0);
  });

  it("console AI schema/table-list context omits the blocked table", async () => {
    const describe = vi.spyOn(schemaApi, "describeTable").mockResolvedValue([] as never);
    const ctx = await buildSchemaContext("conn-a", ["users", BLOCKED]);
    expect(ctx).toContain("users");
    expect(ctx).not.toContain(BLOCKED);
    expect(describe).toHaveBeenCalledTimes(1);

    const list = buildTableListContext(["users", BLOCKED]);
    expect(list).toBe("Tables: users");
  });

  it("describe_table does not reveal a blocked table through a foreign key", async () => {
    vi.spyOn(schemaApi, "describeTable").mockResolvedValue([{ name: "id", data_type: "int", is_pk: true, nullable: false }] as never);
    vi.spyOn(schemaApi, "listIndexes").mockResolvedValue([] as never);
    vi.spyOn(schemaApi, "listForeignKeys").mockResolvedValue([
      { columns: "token_id", referenced_table: BLOCKED, referenced_columns: "id" },
    ] as never);
    const out = await executeAgentToolCall(call("describe_table", { table: "users" }));
    expect(out.status).toBe("completed");
    expect(out.llmFeedback).not.toContain(BLOCKED);
  });

  it("withholds result rows from the model when row samples are turned off", async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ai.send_row_samples = false;
    useSettingsStore.setState({ settings, loaded: true });
    vi.spyOn(schemaApi, "runReadOnlyQuery").mockResolvedValue({
      columns: ["email"], rows: [["alice@example.com"]], rows_affected: null,
    } as never);

    const out = await executeAgentToolCall(call("run_read_query", { sql: "SELECT email FROM users" }));

    expect(out.status).toBe("completed");
    expect(out.llmFeedback).not.toContain("alice@example.com");
    expect(out.llmFeedback).toContain("rowCount");
    // The user still sees the rows in the tool card.
    expect(out.queryResult?.rows).toEqual([["alice@example.com"]]);
  });

  it("redacts a blocked table named in a database error before it reaches the model", async () => {
    vi.spyOn(schemaApi, "runReadOnlyQuery").mockRejectedValue(
      new Error(`relation "${BLOCKED}" violates foreign key constraint`)
    );
    const out = await executeAgentToolCall(call("run_read_query", { sql: "SELECT 1" }));
    expect(out.status).toBe("error");
    expect(out.llmFeedback).not.toContain(BLOCKED);
    expect(out.error).not.toContain(BLOCKED);
  });

  it("keeps the blocked table out of the follow-up request after tool calls", async () => {
    vi.spyOn(schemaApi, "listTables").mockResolvedValue([{ name: "users" }, { name: BLOCKED }] as never);
    const send = vi
      .spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce({
        content: "", provider_label: "p", model_id: "m",
        tool_calls: [{ id: "c1", name: "list_tables", arguments: {} }],
      } as never)
      .mockResolvedValueOnce({ content: "done", provider_label: "p", model_id: "m" } as never);

    await useAgentStore.getState().createThread();
    await useAgentStore.getState().sendMessage({
      content: "what tables exist?", connId: "conn-a", dbType: "postgres", database: "app", agentMode: "auto-safe",
    });

    expect(send).toHaveBeenCalledTimes(2);
    const followUp = JSON.stringify(send.mock.calls[1][0].messages);
    expect(followUp).toContain("users");
    expect(followUp).not.toContain(BLOCKED);
  });
});
