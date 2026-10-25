// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as schemaApi from "../explorer/schemaApi";
import * as agentApi from "./agentApi";
import { useAgentStore } from "./agentStore";
import { useAgentContextStore } from "./agentContextStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useConnectionStore } from "../connection/connectionStore";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";
import { describeGridSelection, formatSharedContext, shareWithAgent } from "./shareWithAgent";
import { renderHook, act } from "@testing-library/react";
import { useAgentSend } from "./useAgentSend";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const reply = (content: string, tool_calls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>) =>
  ({ content, provider_label: "p", model_id: "m", tool_calls }) as never;

describe("user-shared agent context", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAgentContextStore.getState().clear();
    useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
    useWorkspaceStore.setState({ dataVersions: new Map() } as never);
    useConnectionStore.setState({
      activeConnections: [{ id: "A", name: "Conn A", db_type: "postgres" }],
    } as never);
    useAgentStore.setState({
      threads: [{ id: "th", title: "t", messages: [], createdAt: 1, updatedAt: 1 }],
      activeThreadId: "th", sending: false, error: null,
    });
  });

  it("keeps the selected SQL separate from the whole editor and records its version", () => {
    useWorkspaceStore.setState({ dataVersions: new Map([["console:1", 3]]) } as never);

    const res = shareWithAgent({
      kind: "sql-selection", objectId: "console:1", connId: "A",
      title: "Selected SQL", summary: "SELECT id FROM users",
    });

    expect(res.ok).toBe(true);
    const [snap] = useAgentContextStore.getState().shared;
    expect(snap).toMatchObject({ kind: "sql-selection", version: 3 });
    expect(formatSharedContext([snap])).toContain("version 3");
  });

  it("describes grid selections by primary key only, never row contents", () => {
    const text = describeGridSelection({
      table: "users", pkColumn: "id", pkValues: ["1", "2"], selectedCount: 2, filter: "active = true", orderBy: "id",
    });
    expect(text).toContain("Primary key (id): 1, 2");
    expect(text).toContain("Filter: active = true");
    expect(text).not.toMatch(/@|email/);
  });

  it("withholds primary-key values when row samples are turned off", () => {
    const text = describeGridSelection({
      table: "users", pkColumn: "id", pkValues: [], selectedCount: 3, filter: "", orderBy: "", withholdKeys: true,
    });
    expect(text).toContain("Selected rows: 3");
    expect(text).toContain("withheld");
  });

  it("refuses to share text about a table hidden from AI", () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ai.context_blacklist_tables = ["secret_tokens"];
    useSettingsStore.setState({ settings, loaded: true });

    const res = shareWithAgent({
      kind: "sql-selection", objectId: "console:1", connId: "A",
      title: "Selected SQL", summary: "SELECT * FROM secret_tokens",
    });

    expect(res).toEqual({ ok: false, blockedTable: "secret_tokens" });
    expect(useAgentContextStore.getState().shared).toHaveLength(0);
  });

  it("blocks the write when the object already changed before the call runs", async () => {
    const run = vi.spyOn(schemaApi, "runQuery");
    vi.spyOn(agentApi, "sendAgentChatMessage")
      .mockImplementationOnce(async () => {
        useWorkspaceStore.getState().bumpDataVersion("A:users"); // changes while the model is answering
        return reply("", [{ id: "w1", name: "execute_write_query", arguments: { sql: "UPDATE users SET a = 1" } }]);
      })
      .mockResolvedValueOnce(reply("understood"));

    await useAgentStore.getState().sendMessage({
      content: "fix it", connId: "A", dbType: "postgres", agentMode: "full-auto",
      sharedContext: [{ id: "x", kind: "grid-selection", objectId: "A:users", connId: "A", version: 0, title: "Selected rows", summary: "" }],
    });

    expect(run).not.toHaveBeenCalled();
    const call = useAgentStore.getState().threads[0].messages[1].toolCalls?.[0];
    expect(call?.status).toBe("error");
    expect(call?.resultSummary).toContain("changed since it was shared");
  });

  it("sends the shared snapshot with the next message and then clears it", async () => {
    const api = vi.spyOn(agentApi, "sendAgentChatMessage").mockResolvedValue(reply("ok"));
    shareWithAgent({
      kind: "sql-error", objectId: "console:1", connId: "A", title: "Last error", summary: "syntax error at or near FORM",
    });

    const { result } = renderHook(() =>
      useAgentSend({
        conn: { id: "A", db_type: "postgres" }, activeObj: null, namespace: null,
        modelId: "", mode: "ask", promptDraft: "",
      })
    );
    await act(async () => { await result.current("why?"); });

    expect(api.mock.calls[0][0].activeContext).toContain("syntax error at or near FORM");
    expect(useAgentContextStore.getState().shared).toHaveLength(0);
  });
});
