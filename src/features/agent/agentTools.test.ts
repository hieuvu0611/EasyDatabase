import { describe, it, expect, vi, beforeEach } from "vitest";
import * as schemaApi from "../explorer/schemaApi";
import { executeAgentToolCall } from "./agentTools";
import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { consoleConnectionMismatch } from "../workspace/receipts";
import { computeActionDigest } from "./agentActionTarget";
import type { AgentActionTarget, AgentToolCall } from "./agentTypes";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const TARGET: AgentActionTarget = {
  connId: "conn-a", dbType: "postgres", database: "app", schema: null,
  environment: "development", connName: "Conn A",
};
const call = (c: Omit<AgentToolCall, "target" | "status" | "digest">): AgentToolCall => ({
  ...c, status: "running", target: TARGET,
  digest: computeActionDigest(c.name, c.arguments ?? {}, TARGET),
});
const RESULT = { columns: ["n"], rows: [[1]], rows_affected: null };

describe("agent read tool uses the backend read-only path", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useWorkspaceStore.setState({ pendingErDiagrams: new Map(), erDiagramReceipts: new Map() });
    useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
    useConnectionStore.setState({
      activeConnections: [{ id: "conn-a", name: "Conn A", db_type: "postgres" }],
    } as never);
  });

  it("refuses a call that carries no digest", async () => {
    const readOnly = vi.spyOn(schemaApi, "runReadOnlyQuery").mockResolvedValue(RESULT as never);
    const unsigned: AgentToolCall = {
      id: "t0", name: "run_read_query", arguments: { sql: "SELECT 1" },
      status: "running", target: TARGET,
    };

    const out = await executeAgentToolCall(unsigned);

    expect(out.status).toBe("error");
    expect(readOnly).not.toHaveBeenCalled();
  });

  it("routes run_read_query through runReadOnlyQuery and never runQuery", async () => {
    const readOnly = vi.spyOn(schemaApi, "runReadOnlyQuery").mockResolvedValue(RESULT as never);
    const generic = vi.spyOn(schemaApi, "runQuery");

    const out = await executeAgentToolCall(
      call({ id: "t1", name: "run_read_query", arguments: { sql: "SELECT 1" } })
    );

    expect(out.status).toBe("completed");
    expect(readOnly).toHaveBeenCalledWith("conn-a", "SELECT 1");
    expect(generic).not.toHaveBeenCalled();
  });

  it("surfaces the backend rejection of a write disguised as a read", async () => {
    vi.spyOn(schemaApi, "runReadOnlyQuery").mockRejectedValue(new Error("Statement is not read-only."));

    const out = await executeAgentToolCall(
      call({ id: "t2", name: "run_read_query", arguments: { sql: "SELECT * INTO audit_copy FROM users" } })
    );

    expect(out.status).toBe("error");
    expect(out.error).toContain("not read-only");
  });

  it("rejects tools that are not in the registry", async () => {
    const out = await executeAgentToolCall(call({ id: "t3", name: "drop_everything", arguments: {} }));
    expect(out.status).toBe("error");
    expect(out.error).toContain("Unsupported tool");
  });

  it("hands console auto-runs to the console and reports what the console returned", async () => {
    const readOnly = vi.spyOn(schemaApi, "runReadOnlyQuery");
    const generic = vi.spyOn(schemaApi, "runQuery");
    // Stand-in for the mounted console: it runs the request and posts a receipt.
    const stop = useWorkspaceStore.subscribe((state) => {
      for (const pending of state.pendingConsoleSql.values()) {
        const id = pending.autoRunOperationId;
        if (id && !state.consoleRunReceipts.has(id)) {
          setTimeout(() => state.postConsoleRunReceipt(id, {
            status: "completed", columns: ["n"], rows: [[1]], rowCount: 1, durationMs: 4,
          }), 0);
        }
      }
    });

    const out = await executeAgentToolCall(
      call({ id: "t4", name: "open_sql_console", arguments: { sql: "SELECT 1", auto_run: true } })
    );
    stop();

    expect(out.status).toBe("completed");
    expect(out.receipt?.status).toBe("completed");
    expect(out.queryResult?.rows).toEqual([[1]]);
    expect(readOnly).not.toHaveBeenCalled();
    expect(generic).not.toHaveBeenCalled();
  });

  it("does not claim success when the console never acknowledges the run", async () => {
    vi.useFakeTimers();
    try {
      const pending = executeAgentToolCall(
        call({ id: "t6", name: "open_sql_console", arguments: { sql: "SELECT 1", auto_run: true } })
      );
      await vi.advanceTimersByTimeAsync(21_000);
      const out = await pending;
      expect(out.receipt?.status).toBe("unconfirmed");
      expect(out.llmFeedback).toContain("Do not assume it ran");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not claim ER focus succeeded when no diagram acknowledges it", async () => {
    vi.useFakeTimers();
    try {
      const pending = executeAgentToolCall(
        call({ id: "er-timeout", name: "open_er_diagram", arguments: { table: "users" } })
      );
      await vi.advanceTimersByTimeAsync(21_000);
      const out = await pending;
      expect(out.receipt?.status).toBe("unconfirmed");
      expect(out.llmFeedback).toContain("NOT confirmed");
      expect(useWorkspaceStore.getState().pendingErDiagrams.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects invalid ER controls before opening a tab", async () => {
    useWorkspaceStore.setState({ openObjects: [], activeObjectId: null });
    const out = await executeAgentToolCall(call({
      id: "er-invalid", name: "open_er_diagram", arguments: { table: "users", focus_depth: "recursive" },
    }));
    expect(out.status).toBe("error");
    expect(useWorkspaceStore.getState().openObjects).toEqual([]);
  });

  it("refuses ER focus on tables hidden from the agent", async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ai.context_blacklist_tables = ["secret_tokens"];
    useSettingsStore.setState({ settings });
    useWorkspaceStore.setState({ openObjects: [], activeObjectId: null });
    const out = await executeAgentToolCall(call({
      id: "er-blocked", name: "open_er_diagram", arguments: { table: "secret_tokens" },
    }));
    expect(out.status).toBe("error");
    expect(useWorkspaceStore.getState().openObjects).toEqual([]);
  });

  it("returns a console failure to the model as an error", async () => {
    const stop = useWorkspaceStore.subscribe((state) => {
      for (const pending of state.pendingConsoleSql.values()) {
        const id = pending.autoRunOperationId;
        if (id && !state.consoleRunReceipts.has(id)) {
          setTimeout(() => state.postConsoleRunReceipt(id, {
            status: "error", columns: [], rows: [], rowCount: 0, durationMs: 1, error: "syntax error",
          }), 0);
        }
      }
    });
    const out = await executeAgentToolCall(
      call({ id: "t7", name: "open_sql_console", arguments: { sql: "SELEC 1", auto_run: true } })
    );
    stop();
    expect(out.status).toBe("error");
    expect(out.error).toContain("syntax error");
  });

  it("confirms an applied table filter and flags one the grid never consumed", async () => {
    // The grid consumes pending filters; simulate it for the first call only.
    const consume = useWorkspaceStore.subscribe((state) => {
      for (const id of state.pendingFilters.keys()) setTimeout(() => state.clearPendingFilter(id), 0);
    });
    const applied = await executeAgentToolCall(
      call({ id: "t8", name: "open_table_tab", arguments: { table: "users", filter: "active = true" } })
    );
    consume();
    expect(applied.receipt?.status).toBe("applied");

    vi.useFakeTimers();
    try {
      const pending = executeAgentToolCall(
        call({ id: "t9", name: "open_table_tab", arguments: { table: "orders", filter: "id > 1" } })
      );
      await vi.advanceTimersByTimeAsync(3_500);
      const out = await pending;
      expect(out.receipt?.status).toBe("unconfirmed");
      expect(out.llmFeedback).toContain("NOT confirmed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("errors when a database tool has no target", async () => {
    const out = await executeAgentToolCall({
      id: "t5", name: "run_read_query", arguments: { sql: "SELECT 1" }, status: "running",
    });
    expect(out.status).toBe("error");
    expect(out.error).toContain("No active database connection");
  });

  it("refuses a console run requested for another connection", () => {
    expect(consoleConnectionMismatch("conn-a", "conn-a")).toBeNull();
    expect(consoleConnectionMismatch(undefined, "conn-b")).toBeNull();
    const receipt = consoleConnectionMismatch("conn-a", "conn-b");
    expect(receipt?.status).toBe("error");
    expect(receipt?.error).toContain("different database");
  });

  it("passes the target connection to the console with the run request", async () => {
    let seenConn: string | undefined;
    const stop = useWorkspaceStore.subscribe((state) => {
      for (const pending of state.pendingConsoleSql.values()) {
        if (pending.autoRunOperationId && !state.consoleRunReceipts.has(pending.autoRunOperationId)) {
          seenConn = pending.connId;
          const id = pending.autoRunOperationId;
          setTimeout(() => state.postConsoleRunReceipt(id, {
            status: "completed", columns: [], rows: [], rowCount: 0, durationMs: 1,
          }), 0);
        }
      }
    });
    await executeAgentToolCall(call({ id: "t10", name: "open_sql_console", arguments: { sql: "SELECT 1", auto_run: true } }));
    stop();
    expect(seenConn).toBe("conn-a");
  });

  it("explain_query goes through the backend plan command and never runQuery", async () => {
    const explain = vi.spyOn(schemaApi, "explainQuery").mockResolvedValue({
      columns: ["QUERY PLAN"], rows: [["Seq Scan on users"]], rows_affected: null,
    } as never);
    const generic = vi.spyOn(schemaApi, "runQuery");

    const out = await executeAgentToolCall(call({ id: "t11", name: "explain_query", arguments: { sql: "SELECT * FROM users", analyze: true } }));

    expect(explain).toHaveBeenCalledWith("conn-a", "SELECT * FROM users", true);
    expect(generic).not.toHaveBeenCalled();
    expect(out.llmFeedback).toContain("Seq Scan on users");
  });

  it("surfaces the backend refusal to explain a write", async () => {
    vi.spyOn(schemaApi, "explainQuery").mockRejectedValue(new Error("Only read statements can be explained here."));
    const out = await executeAgentToolCall(call({ id: "t12", name: "explain_query", arguments: { sql: "DELETE FROM users" } }));
    expect(out.status).toBe("error");
    expect(out.error).toContain("Only read statements");
  });

  it("propagates target.schema as explicit namespace across interleaved tool calls", async () => {
    const listTablesSpy = vi.spyOn(schemaApi, "listTables").mockResolvedValue([
      { name: "items", table_type: "BASE TABLE" },
    ] as never);
    const describeSpy = vi.spyOn(schemaApi, "describeTable").mockResolvedValue([
      { name: "id", data_type: "int4", nullable: false, is_pk: true, default_value: null, extra: "" },
    ] as never);
    const readQuerySpy = vi.spyOn(schemaApi, "runReadOnlyQuery").mockResolvedValue(RESULT as never);

    const targetSpecial: AgentActionTarget = {
      ...TARGET,
      schema: "schema.with.dot",
    };
    const targetAnalytics: AgentActionTarget = {
      ...TARGET,
      schema: "analytics",
    };

    await executeAgentToolCall({
      id: "t13",
      name: "list_tables",
      arguments: {},
      status: "running",
      target: targetSpecial,
      digest: computeActionDigest("list_tables", {}, targetSpecial),
    });
    await executeAgentToolCall({
      id: "t14",
      name: "describe_table",
      arguments: { table: "items" },
      status: "running",
      target: targetAnalytics,
      digest: computeActionDigest("describe_table", { table: "items" }, targetAnalytics),
    });
    await executeAgentToolCall({
      id: "t15",
      name: "run_read_query",
      arguments: { sql: "SELECT 1" },
      status: "running",
      target: targetSpecial,
      digest: computeActionDigest("run_read_query", { sql: "SELECT 1" }, targetSpecial),
    });

    expect(listTablesSpy).toHaveBeenCalledWith("conn-a", "schema.with.dot");
    expect(describeSpy).toHaveBeenCalledWith("conn-a", "items", "analytics");
    expect(readQuerySpy).toHaveBeenCalledWith("conn-a", "SELECT 1", "schema.with.dot");
  });

  it("rejects mismatched args.schema on MongoDB/Redis and allows matching args.database + args.schema on PostgreSQL", async () => {
    const readQuerySpy = vi.spyOn(schemaApi, "runReadOnlyQuery").mockResolvedValue(RESULT as never);

    const mongoTarget: AgentActionTarget = {
      connId: "conn-a",
      dbType: "mongodb",
      database: "shop_db",
      schema: null,
      environment: "development",
      connName: "Mongo A",
    };
    const bypassAttempt = await executeAgentToolCall({
      id: "t16",
      name: "run_read_query",
      arguments: { sql: "db.users.find({})", schema: "other_db" },
      status: "running",
      target: mongoTarget,
      digest: computeActionDigest("run_read_query", { sql: "db.users.find({})", schema: "other_db" }, mongoTarget),
    });
    expect(bypassAttempt.status).toBe("error");
    expect(bypassAttempt.error).toContain("different database");

    const pgTarget: AgentActionTarget = {
      connId: "conn-a",
      dbType: "postgres",
      database: "mydb",
      schema: "sales",
      environment: "development",
      connName: "PG A",
    };
    const validPgCall = await executeAgentToolCall({
      id: "t17",
      name: "run_read_query",
      arguments: { sql: "SELECT 1", database: "mydb", schema: "sales" },
      status: "running",
      target: pgTarget,
      digest: computeActionDigest("run_read_query", { sql: "SELECT 1", database: "mydb", schema: "sales" }, pgTarget),
    });
    expect(validPgCall.status).toBe("completed");
    expect(readQuerySpy).toHaveBeenCalledWith("conn-a", "SELECT 1", "sales");
  });
});
