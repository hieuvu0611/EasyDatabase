import { describe, it, expect, vi, beforeEach } from "vitest";
import * as schemaApi from "../explorer/schemaApi";
import * as agentApi from "./agentApi";
import * as consoleQueryApi from "../sql-console/consoleQueryApi";
import { useAgentStore } from "./agentStore";
import { useConnectionStore } from "../connection/connectionStore";
import { computeActionDigest } from "./agentActionTarget";
import type { AgentActionTarget, AgentThread } from "./agentTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const TARGET_A: AgentActionTarget = {
  connId: "conn-a", dbType: "postgres", database: "app", schema: null,
  environment: "development", connName: "Conn A",
};
const SQL = "UPDATE users SET active = false";

function seedPendingWrite(args: Record<string, unknown> = { sql: SQL }) {
  const thread: AgentThread = {
    id: "th1", title: "t", createdAt: 1, updatedAt: 1,
    messages: [{
      id: "m1", role: "assistant", content: "", timestamp: 1,
      toolCalls: [{
        id: "tc1", name: "execute_write_query", arguments: args, status: "pending_approval",
        target: TARGET_A, digest: computeActionDigest("execute_write_query", args, TARGET_A),
      }],
    }],
  };
  useAgentStore.setState({ threads: [thread], activeThreadId: "th1", sending: false });
}

const toolStatus = () =>
  useAgentStore.getState().threads[0].messages[0].toolCalls?.[0];

describe("agent approval is bound to the proposed target", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(consoleQueryApi, "runConsoleQuery").mockImplementation((connId, sql, namespace) =>
      namespace ? schemaApi.runQuery(connId, sql, namespace) : schemaApi.runQuery(connId, sql));
    vi.spyOn(agentApi, "sendAgentChatMessage").mockResolvedValue({
      content: "done", provider_label: "p", model_id: "m",
    } as never);
    useConnectionStore.setState({
      activeConnections: [
        { id: "conn-a", name: "Conn A", db_type: "postgres" },
        { id: "conn-b", name: "Conn B", db_type: "postgres" },
      ],
      activeConnectionId: "conn-b",
    } as never);
  });

  it("executes on the original connection even when another one is selected", async () => {
    seedPendingWrite();
    const run = vi.spyOn(schemaApi, "runQuery").mockResolvedValue({ columns: [], rows: [], rows_affected: 1 } as never);

    await useAgentStore.getState().approveToolCall("th1", "m1", "tc1");

    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("conn-a", SQL);
    expect(toolStatus()?.status).toBe("completed");
  });

  it("runs a double approval only once", async () => {
    seedPendingWrite();
    const run = vi.spyOn(schemaApi, "runQuery").mockResolvedValue({ columns: [], rows: [], rows_affected: 1 } as never);

    await Promise.all([
      useAgentStore.getState().approveToolCall("th1", "m1", "tc1"),
      useAgentStore.getState().approveToolCall("th1", "m1", "tc1"),
    ]);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it("fails instead of falling back when the target connection is gone", async () => {
    seedPendingWrite();
    useConnectionStore.setState({
      activeConnections: [{ id: "conn-b", name: "Conn B", db_type: "postgres" }],
    } as never);
    const run = vi.spyOn(schemaApi, "runQuery");

    await useAgentStore.getState().approveToolCall("th1", "m1", "tc1");

    expect(run).not.toHaveBeenCalled();
    expect(toolStatus()?.status).toBe("error");
    expect(toolStatus()?.resultSummary).toContain("no longer connected");
  });

  it("refuses model-supplied arguments that point at another connection", async () => {
    seedPendingWrite({ sql: SQL, conn_id: "conn-b" });
    const run = vi.spyOn(schemaApi, "runQuery");

    await useAgentStore.getState().approveToolCall("th1", "m1", "tc1");

    expect(run).not.toHaveBeenCalled();
    expect(toolStatus()?.status).toBe("error");
  });

  it("refuses a proposal whose arguments changed after the digest was taken", async () => {
    seedPendingWrite();
    useAgentStore.setState((s) => ({
      threads: s.threads.map((t) => ({
        ...t,
        messages: t.messages.map((m) => ({
          ...m,
          toolCalls: m.toolCalls?.map((c) => ({ ...c, arguments: { sql: "DELETE FROM users" } })),
        })),
      })),
    }));
    const run = vi.spyOn(schemaApi, "runQuery");

    await useAgentStore.getState().approveToolCall("th1", "m1", "tc1");

    expect(run).not.toHaveBeenCalled();
    expect(toolStatus()?.status).toBe("error");
  });

  it("cannot reject a call that already ran", async () => {
    seedPendingWrite();
    vi.spyOn(schemaApi, "runQuery").mockResolvedValue({ columns: [], rows: [], rows_affected: 1 } as never);
    await useAgentStore.getState().approveToolCall("th1", "m1", "tc1");

    useAgentStore.getState().rejectToolCall("th1", "m1", "tc1");

    expect(toolStatus()?.status).toBe("completed");
  });
});
