// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, within, fireEvent, renderHook } from "@testing-library/react";
import { useAgentTarget } from "./useAgentTarget";
import { AgentChatPanel } from "./AgentChatPanel";
import { useAgentStore } from "./agentStore";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";
import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function setup(env: "development" | "production") {
  useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
  useConnectionStore.setState({
    activeConnections: [
      { id: "c1", name: "Orders DB", db_type: "postgres", host: "h", port: 5432, database: "orders" },
    ],
    activeConnectionId: "c1",
    savedConnections: [
      { id: "c1", name: "Orders DB", db_type: "postgres", advanced: { environment_tag: env } },
    ],
  } as never);
  useWorkspaceStore.setState({ openObjects: [], activeObjectId: null } as never);
  useAgentStore.getState().setAgentMode("full-auto");
}

describe("agent target + production safety", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it("shows the target connection with its environment badge", () => {
    setup("production");
    render(<AgentChatPanel onOpenSettings={vi.fn()} />);
    const target = screen.getByTestId("agent-target");
    expect(within(target).getByText("Orders DB")).toBeTruthy();
    expect(within(target).getByTitle("production")).toBeTruthy();
  });

  it("drops Full auto when the target is production", () => {
    setup("production");
    render(<AgentChatPanel onOpenSettings={vi.fn()} />);
    expect(useAgentStore.getState().agentMode).toBe("auto-safe");
    fireEvent.click(within(screen.getByTestId("agent-mode-select")).getByRole("combobox"));
    expect(screen.getByRole("option", { name: "Full auto" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps Full auto on a development connection", () => {
    setup("development");
    render(<AgentChatPanel onOpenSettings={vi.fn()} />);
    expect(useAgentStore.getState().agentMode).toBe("full-auto");
  });

  it("defaults PostgreSQL agent scope to public instead of the connection's database name", () => {
    setup("development");
    useConnectionStore.setState({ savedConnections: [{
      ...useConnectionStore.getState().savedConnections[0], database: "orders",
    }] });
    const { result, rerender } = renderHook(() => useAgentTarget(null));
    expect(result.current.namespace).toBe("public");
    useWorkspaceStore.getState().openObject({
      id: "c1:sales:users", connId: "c1", table: "users", label: "users",
      engine: "postgres", database: "sales",
    });
    rerender();
    expect(result.current.namespace).toBe("sales");
  });
});
