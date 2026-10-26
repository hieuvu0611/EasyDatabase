import { describe, it, expect, vi, beforeEach } from "vitest";
import * as schemaApi from "../explorer/schemaApi";
import * as agentApi from "./agentApi";
import { useAgentStore } from "./agentStore";
import { buildHistory, normalizeInterruptedRuns, MAX_TOOL_STEPS } from "./agentRun";
import { useConnectionStore } from "../connection/connectionStore";
import type { AgentThread } from "./agentTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const reply = (content: string, tool_calls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>) =>
  ({ content, provider_label: "p", model_id: "m", tool_calls }) as never;

const thread = () => useAgentStore.getState().threads[0];
const send = (agentMode: "ask" | "auto-safe" = "ask") =>
  useAgentStore.getState().sendMessage({
    content: "go", connId: "conn-a", dbType: "postgres", database: "app", agentMode,
  });

describe("agent run state machine", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useConnectionStore.setState({
      activeConnections: [{ id: "conn-a", name: "Conn A", db_type: "postgres" }],
    } as never);
    useAgentStore.setState({
      threads: [{ id: "th", title: "t", messages: [], createdAt: 1, updatedAt: 1 }],
      activeThreadId: "th", sending: false, error: null,
    });
    vi.spyOn(schemaApi, "listTables").mockResolvedValue([{ name: "users" }] as never);
    vi.spyOn(schemaApi, "runReadOnlyQuery").mockResolvedValue({ columns: ["n"], rows: [[1]], rows_affected: null } as never);
  });

  it("continues the same run after approval and handles tool calls in the follow-up", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [{ id: "c1", name: "list_tables", arguments: {} }]))
      .mockResolvedValueOnce(reply("", [{ id: "c2", name: "run_read_query", arguments: { sql: "SELECT 1" } }]))
      .mockResolvedValueOnce(reply("all done"));

    await send("ask");
    expect(thread().run?.status).toBe("awaiting_approval");

    await useAgentStore.getState().approveToolCall("th", thread().messages[1].id, "c1");
    expect(thread().run?.status).toBe("awaiting_approval"); // follow-up asked for another tool

    await useAgentStore.getState().approveToolCall("th", thread().messages[2].id, "c2");

    expect(api).toHaveBeenCalledTimes(3);
    expect(thread().run?.status).toBe("completed");
    expect(thread().messages.at(-1)?.content).toBe("all done");
  });

  it("feeds every result of a multi-tool turn back to the model", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [
        { id: "c1", name: "list_tables", arguments: {} },
        { id: "c2", name: "run_read_query", arguments: { sql: "SELECT 1" } },
      ]))
      .mockResolvedValueOnce(reply("done"));

    await send("ask");
    const msgId = thread().messages[1].id;
    await useAgentStore.getState().approveToolCall("th", msgId, "c1");
    expect(api).toHaveBeenCalledTimes(1); // still waiting for c2
    await useAgentStore.getState().approveToolCall("th", msgId, "c2");

    const history = JSON.stringify(api.mock.calls[1][0].messages);
    expect(history).toContain("call c1");
    expect(history).toContain("call c2");
  });

  it("tells the model a call was rejected and continues", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [{ id: "c1", name: "run_read_query", arguments: { sql: "SELECT 1" } }]))
      .mockResolvedValueOnce(reply("ok, I will not run it"));

    await send("ask");
    await useAgentStore.getState().rejectToolCall("th", thread().messages[1].id, "c1");

    expect(api).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(api.mock.calls[1][0].messages)).toContain("Rejected by the user");
    expect(thread().run?.status).toBe("completed");
  });

  it("reports budget_exhausted instead of completed when the model keeps calling tools", async () => {
    let n = 0;
    vi.spyOn(agentApi, "sendAgentChatMessage").mockImplementation(async () =>
      reply("", [{ id: `c${n}`, name: "run_read_query", arguments: { sql: `SELECT ${n++}` } }])
    );

    await send("auto-safe");

    expect(n).toBe(MAX_TOOL_STEPS);
    expect(thread().run?.status).toBe("budget_exhausted");
    expect(useAgentStore.getState().sending).toBe(false);
  });

  it("keeps earlier tool results visible to the model on the next user turn", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [{ id: "c1", name: "list_tables", arguments: {} }]))
      .mockResolvedValueOnce(reply("you have users"))
      .mockResolvedValueOnce(reply("sure"));

    await send("auto-safe");
    await useAgentStore.getState().sendMessage({ content: "and now?", connId: "conn-a", dbType: "postgres", agentMode: "auto-safe" });

    const lastRequest = JSON.stringify(api.mock.calls[2][0].messages);
    expect(lastRequest).toContain("Tables (1): users");
  });

  it("resumes from the run context stored on the thread, not from live panel state", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [{ id: "c1", name: "list_tables", arguments: {} }]))
      .mockResolvedValueOnce(reply("done"));

    await useAgentStore.getState().sendMessage({
      content: "go", connId: "conn-a", dbType: "postgres", database: "app", agentMode: "ask",
      schemaContext: "SCHEMA-A", modelId: "model-x",
    });
    useAgentStore.setState({ selectedModelId: "other-model" });
    await useAgentStore.getState().approveToolCall("th", thread().messages[1].id, "c1");

    expect(api.mock.calls[1][0].schemaContext).toBe("SCHEMA-A");
    expect(api.mock.calls[1][0].modelId).toBe("model-x");
  });

  it("does not resume twice when decisions land concurrently", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [
        { id: "c1", name: "list_tables", arguments: {} },
        { id: "c2", name: "list_tables", arguments: {} },
      ]))
      .mockResolvedValue(reply("done"));

    await send("ask");
    const msgId = thread().messages[1].id;
    await Promise.all([
      useAgentStore.getState().approveToolCall("th", msgId, "c1"),
      useAgentStore.getState().approveToolCall("th", msgId, "c2"),
    ]);

    expect(api).toHaveBeenCalledTimes(2);
  });

  it("marks runs and write calls that were in flight at shutdown as interrupted", () => {
    const stuck: AgentThread = {
      id: "x", title: "t", createdAt: 1, updatedAt: 1,
      run: { status: "running", stepsUsed: 1, context: {} as never },
      messages: [{
        id: "m", role: "assistant", content: "", timestamp: 1,
        toolCalls: [{ id: "w", name: "execute_write_query", arguments: {}, status: "running" }],
      }],
    };
    const [fixed] = normalizeInterruptedRuns([stuck]);
    expect(fixed.run?.status).toBe("failed");
    expect(fixed.messages[0].toolCalls?.[0].status).toBe("error");
    expect(fixed.messages[0].toolCalls?.[0].feedback).toContain("Interrupted");
  });

  it("stops history at an assistant turn whose calls are still pending", () => {
    const t: AgentThread = {
      id: "x", title: "t", createdAt: 1, updatedAt: 1,
      messages: [
        { id: "u", role: "user", content: "hi", timestamp: 1 },
        { id: "a", role: "assistant", content: "", timestamp: 2,
          toolCalls: [{ id: "c", name: "list_tables", arguments: {}, status: "pending_approval" }] },
      ],
    };
    expect(buildHistory(t).some((m) => m.content.includes("[Tool Execution Results]"))).toBe(false);
  });

  it("sends tool calls and results as structured entries keyed by call ID", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [{ id: "c1", name: "list_tables", arguments: {} }]))
      .mockResolvedValueOnce(reply("done"));

    await send("auto-safe");

    const msgs = api.mock.calls[1][0].messages;
    expect(msgs[1].tool_calls?.[0]).toMatchObject({ id: "c1", name: "list_tables" });
    expect(msgs[2].tool_results?.[0].id).toBe("c1");
  });

  it("does not execute a call the backend flagged as invalid and tells the model why", async () => {
    const run = vi.spyOn(schemaApi, "runReadOnlyQuery");
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce({
        content: "", provider_label: "p", model_id: "m",
        tool_calls: [{ id: "bad", name: "run_read_query", arguments: { sql: "SELECT 1", conn_id: "x" }, error: "Unknown argument `conn_id` for tool `run_read_query`." }],
      } as never)
      .mockResolvedValueOnce(reply("fixed"));

    await send("auto-safe");

    expect(run).not.toHaveBeenCalled();
    expect(JSON.stringify(api.mock.calls[1][0].messages)).toContain("Unknown argument");
    expect(thread().messages[1].toolCalls?.[0].status).toBe("error");
  });

  it("records whether the provider used native tools or the text fallback", async () => {
    vi.spyOn(agentApi, "sendAgentChatMessage").mockResolvedValueOnce({
      content: "hi", provider_label: "p", model_id: "m", tool_mode: "text",
    } as never);
    await send("auto-safe");
    expect(thread().run?.toolMode).toBe("text");
  });

  it("supersedes proposals still pending when the user sends a new message, and the model sees it", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [{ id: "c1", name: "run_read_query", arguments: { sql: "SELECT 1" } }]))
      .mockResolvedValueOnce(reply("fine"));

    await send("ask");
    expect(thread().run?.status).toBe("awaiting_approval");
    await useAgentStore.getState().sendMessage({
      content: "never mind, do something else", connId: "conn-a", dbType: "postgres", agentMode: "ask",
    });

    expect(thread().messages[1].toolCalls?.[0].status).toBe("rejected");
    const wire = api.mock.calls[1][0].messages;
    expect(wire.at(-1)?.content).toBe("never mind, do something else");
    expect(JSON.stringify(wire)).toContain("Superseded");
  });

  it("stops after the step in flight and drops its answer instead of acting on it", async () => {
    const run = vi.spyOn(schemaApi, "runReadOnlyQuery");
    vi.spyOn(agentApi, "sendAgentChatMessage").mockImplementationOnce(async () => {
      useAgentStore.getState().cancelRun("th"); // the user hits Stop while the model is answering
      return reply("", [{ id: "c1", name: "run_read_query", arguments: { sql: "SELECT 1" } }]);
    });

    await send("auto-safe");

    expect(run).not.toHaveBeenCalled();
    expect(thread().run?.status).toBe("cancelled");
    expect(thread().messages).toHaveLength(1); // only the user message: the cancelled answer is not recorded
    expect(useAgentStore.getState().sending).toBe(false);
  });

  it("deleting an in-flight conversation drops late tool calls without affecting a newer run", async () => {
    let resolveOld: (value: ReturnType<typeof reply>) => void = () => {};
    let resolveNew: (value: ReturnType<typeof reply>) => void = () => {};
    const api = vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveNew = resolve; }));
    const read = vi.spyOn(schemaApi, "runReadOnlyQuery");
    const oldRun = send("auto-safe");
    expect(api).toHaveBeenCalledTimes(1);
    useAgentStore.getState().deleteThread("th");
    expect(useAgentStore.getState().sending).toBe(false);
    expect(useAgentStore.getState().threads.some((t) => t.id === "th")).toBe(false);

    const nextRun = send("auto-safe");
    expect(api).toHaveBeenCalledTimes(2);
    resolveOld(reply("", [{ id: "late", name: "run_read_query", arguments: { sql: "SELECT 99" } }]));
    await oldRun;
    expect(read).not.toHaveBeenCalled();
    expect(useAgentStore.getState().sending).toBe(true);
    resolveNew(reply("new conversation answer"));
    await nextRun;
    expect(thread().messages.at(-1)?.content).toBe("new conversation answer");
    expect(useAgentStore.getState().sending).toBe(false);
  });

  it("clearing an in-flight conversation does not let its late answer run tools", async () => {
    let resolveOld: (value: ReturnType<typeof reply>) => void = () => {};
    vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(reply("new answer"));
    const read = vi.spyOn(schemaApi, "runReadOnlyQuery");
    const oldRun = send("auto-safe");
    useAgentStore.getState().clearActiveThread();
    expect(useAgentStore.getState().sending).toBe(false);
    expect(thread().messages).toEqual([]);
    await send("auto-safe");
    resolveOld(reply("", [{ id: "late", name: "run_read_query", arguments: { sql: "SELECT 99" } }]));
    await oldRun;
    expect(read).not.toHaveBeenCalled();
    expect(thread().messages).toHaveLength(2);
    expect(thread().messages[1].content).toBe("new answer");
  });

  it("closes a run that is waiting for approval and cancels its proposals", async () => {
    const write = vi.spyOn(schemaApi, "runQuery");
    vi.spyOn(agentApi, "sendAgentChatMessage").mockResolvedValueOnce(
      reply("", [{ id: "w1", name: "execute_write_query", arguments: { sql: "DELETE FROM t" } }])
    );
    await send("ask");
    expect(thread().run?.status).toBe("awaiting_approval");

    useAgentStore.getState().cancelRun("th");
    await useAgentStore.getState().approveToolCall("th", thread().messages[1].id, "w1");

    expect(thread().run?.status).toBe("cancelled");
    expect(thread().messages[1].toolCalls?.[0].status).toBe("rejected");
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps running with no component mounted: the run lives in the store", async () => {
    vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [{ id: "c1", name: "list_tables", arguments: {} }]))
      .mockResolvedValueOnce(reply("done"));
    await send("auto-safe"); // nothing is rendered in this file
    expect(thread().run?.status).toBe("completed");
  });

  it("marks a write whose connection failed in flight as outcome unknown and forbids a blind retry", async () => {
    vi.spyOn(schemaApi, "runQuery").mockRejectedValue(new Error("connection reset by peer"));
    vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValueOnce(reply("", [{ id: "w1", name: "execute_write_query", arguments: { sql: "UPDATE t SET a = 1" } }]))
      .mockResolvedValueOnce(reply("I will check the data first."));

    await send("auto-safe");
    await useAgentStore.getState().approveToolCall("th", thread().messages[1].id, "w1");

    const call = thread().messages[1].toolCalls?.[0];
    expect(call?.status).toBe("error");
    expect(call?.resultSummary).toContain("Outcome unknown");
    expect(call?.feedback).toContain("Do NOT retry");
  });

  it("does not let a late Stop cancel the next message", async () => {
    let n = 0;
    vi.spyOn(schemaApi, "runReadOnlyQuery").mockImplementation(async () => {
      // Stop is pressed while the last allowed step's tool is running.
      if (n === MAX_TOOL_STEPS) useAgentStore.getState().cancelRun("th");
      return { columns: [], rows: [], rows_affected: null } as never;
    });
    vi.spyOn(agentApi, "sendAgentChatMessage").mockImplementation(async () =>
      reply("", [{ id: `c${n}`, name: "run_read_query", arguments: { sql: `SELECT ${n++}` } }])
    );
    await send("auto-safe");
    expect(thread().run?.status).toBe("budget_exhausted");

    const api = vi.spyOn(agentApi, "sendAgentChatMessage").mockReset().mockResolvedValue(reply("fresh answer"));
    await send("auto-safe");

    expect(api).toHaveBeenCalledTimes(1);
    expect(thread().run?.status).toBe("completed");
  });
});
