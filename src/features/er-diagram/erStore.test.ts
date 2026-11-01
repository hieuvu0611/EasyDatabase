import { describe, it, expect, vi, beforeEach } from "vitest";
import { createErStore } from "./erStore";
import * as schemaApi from "../explorer/schemaApi";
import * as erApi from "./erApi";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";

vi.mock("../explorer/schemaApi", () => ({
  listDatabases: vi.fn(),
  switchMongoDb: vi.fn(),
  describeSchema: vi.fn(),
  listTables: vi.fn(),
  describeTable: vi.fn(),
  listIndexes: vi.fn(),
  listForeignKeys: vi.fn(),
  listAllForeignKeys: vi.fn(),
}));

vi.mock("./erApi", () => ({
  loadErLayout: vi.fn(),
  saveErLayout: vi.fn(),
  executeErSql: vi.fn(),
  aiArrangeErLayout: vi.fn(),
}));

describe("erStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(schemaApi.listDatabases).mockResolvedValue(["public"]);
    vi.mocked(schemaApi.switchMongoDb).mockResolvedValue(undefined);
    vi.mocked(schemaApi.describeSchema).mockResolvedValue([
      {
        table_name: "users",
        columns: [
          { name: "id", data_type: "integer", nullable: false, is_pk: true },
          { name: "email", data_type: "character varying(255)", nullable: false, is_pk: false },
        ],
      },
      {
        table_name: "orders",
        columns: [
          { name: "id", data_type: "integer", nullable: false, is_pk: true },
          { name: "user_id", data_type: "integer", nullable: false, is_pk: false },
          { name: "total", data_type: "numeric(10,2)", nullable: false, is_pk: false },
        ],
      },
      {
        table_name: "audit_logs",
        columns: [
          { name: "id", data_type: "integer", nullable: false, is_pk: true },
          { name: "action", data_type: "text", nullable: false, is_pk: false },
        ],
      },
      {
        table_name: "settings",
        columns: [
          { name: "key", data_type: "varchar(64)", nullable: false, is_pk: true },
          { name: "val", data_type: "text", nullable: true, is_pk: false },
        ],
      },
    ]);
    vi.mocked(schemaApi.listIndexes).mockResolvedValue([]);
    vi.mocked(schemaApi.listForeignKeys).mockImplementation(async (_connId, table) => {
      if (table === "orders") {
        return [
          {
            name: "fk_orders_user_id",
            columns: "user_id",
            referenced_table: "users",
            referenced_columns: "id",
            on_update: "CASCADE",
            on_delete: "CASCADE",
          },
        ];
      }
      return [];
    });
    vi.mocked(erApi.saveErLayout).mockResolvedValue(undefined);
  });

  it("still selects public when PostgreSQL schema discovery is unavailable", async () => {
    vi.mocked(schemaApi.listDatabases).mockResolvedValue([]);
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres");
    expect(store.getState().database).toBe("public");
    expect(schemaApi.describeSchema).toHaveBeenCalledWith("conn-1", "public");
    expect(erApi.loadErLayout).toHaveBeenCalledWith("conn-1", "public");
  });

  it("auto-heals a legacy overlapping layout on loadSchema and routes edges to facing handles", async () => {
    // Simulate a legacy broken layout where all 4 tables were stacked at x = 50
    vi.mocked(erApi.loadErLayout).mockResolvedValue(
      JSON.stringify({
        nodes: [
          { id: "users", position: { x: 50, y: 50 } },
          { id: "orders", position: { x: 50, y: 200 } },
          { id: "audit_logs", position: { x: 50, y: 350 } },
          { id: "settings", position: { x: 50, y: 500 } },
        ],
      })
    );

    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    const state = store.getState();
    expect(state.loading).toBe(false);
    expect(state.nodes).toHaveLength(4);
    expect(state.edges).toHaveLength(1);

    const usersNode = state.nodes.find((n) => n.id === "users")!;
    const ordersNode = state.nodes.find((n) => n.id === "orders")!;

    // Users (parent) is placed to the left of Orders (child)
    expect(usersNode.position.x).toBeLessThan(ordersNode.position.x);

    // Edge connects Orders (LEFT side) -> Users (RIGHT side) so it doesn't cross through nodes
    const fkEdge = state.edges[0];
    expect(fkEdge.source).toBe("orders");
    expect(fkEdge.target).toBe("users");
    expect(fkEdge.sourceHandle).toBe("user_id-left-src");
    expect(fkEdge.targetHandle).toBe("id-right-tgt");

    // Healed layout was persisted automatically
    expect(erApi.saveErLayout).toHaveBeenCalled();
  });

  it("flips edge handles dynamically when a node is dragged to the opposite side", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    // Drag 'orders' to the far left of 'users'
    const usersNode = store.getState().nodes.find((n) => n.id === "users")!;
    store.getState().updateNodePosition("orders", usersNode.position.x - 450, usersNode.position.y);

    const fkEdge = store.getState().edges[0];
    expect(fkEdge.sourceHandle).toBe("user_id-right");
    expect(fkEdge.targetHandle).toBe("id-left");
  });

  it("supports switching viewMode to compact and re-routes edges to header handles", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    const prevVersion = store.getState().layoutVersion;
    store.getState().setViewMode("compact");

    const state = store.getState();
    expect(state.viewMode).toBe("compact");
    expect(state.layoutVersion).toBeGreaterThan(prevVersion);
    expect(state.edges[0].sourceHandle).toMatch(/^__header-/);
    expect(state.edges[0].targetHandle).toMatch(/^__header-/);
  });

  it("supports Clean Layout (resetLayout) across hierarchical, grid, and radial modes", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    for (const mode of ["grid", "radial", "hierarchical"] as const) {
      const prevVersion = store.getState().layoutVersion;
      store.getState().resetLayout(mode);
      expect(store.getState().layoutMode).toBe(mode);
      expect(store.getState().layoutVersion).toBe(prevVersion + 1);
    }
  });

  it("organizes tables into AI domains with thinking steps, provider, and tiers when arrangeWithAi succeeds", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    vi.mocked(erApi.aiArrangeErLayout).mockResolvedValue(
      JSON.stringify({
        provider: "OpenAI · gpt-4o",
        thinking_steps: [
          "users is the foundational root table referenced by orders.",
          "Grouped commerce entities separately from platform system tables.",
        ],
        domains: [
          {
            name: "Commerce Core",
            color: "#10b981",
            reason: "Core customer and order transaction flow",
            tables: ["users", "orders"],
            table_tiers: { users: 0, orders: 1 },
          },
          {
            name: "Platform System",
            color: "#ec4899",
            reason: "System configuration and audit trail",
            tables: ["audit_logs", "settings"],
            table_tiers: { settings: 0, audit_logs: 1 },
          },
        ],
      })
    );

    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");
    await store.getState().arrangeWithAi();

    const state = store.getState();
    expect(state.aiArranging).toBe(false);
    expect(state.aiPanelOpen).toBe(true);
    expect(state.aiProvider).toBe("OpenAI · gpt-4o");
    expect(state.aiThinkingSteps).toHaveLength(2);
    expect(state.domainRegions).toHaveLength(2);
    expect(state.aiNotice).toEqual({ type: "ai", domainCount: 2 });

    const usersNode = state.nodes.find((n) => n.id === "users")!;
    const ordersNode = state.nodes.find((n) => n.id === "orders")!;
    expect(usersNode.data.color).toBe("#10b981");
    expect(usersNode.data.domain).toBe("Commerce Core");
    expect(usersNode.position.x).toBeLessThan(ordersNode.position.x);
  });

  it("persists dragged node position without incrementing layoutVersion", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    const versionBeforeDrag = store.getState().layoutVersion;
    vi.mocked(erApi.saveErLayout).mockClear();

    store.getState().updateNodePosition("users", 720, 480);

    const stateAfter = store.getState();
    expect(stateAfter.layoutVersion).toBe(versionBeforeDrag);
    expect(stateAfter.nodes.find((n) => n.id === "users")?.position).toEqual({
      x: 720,
      y: 480,
    });
    expect(erApi.saveErLayout).toHaveBeenCalledTimes(1);
  });

  it("surfaces API error and falls back to heuristic domain clustering when AI errors", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    vi.mocked(erApi.aiArrangeErLayout).mockRejectedValue(
      new Error("Claude API key is not configured")
    );

    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");
    await store.getState().arrangeWithAi();

    const state = store.getState();
    expect(state.aiArranging).toBe(false);
    expect(state.aiError).toContain("Claude API key is not configured");
    expect(state.domainRegions.length).toBeGreaterThanOrEqual(2);
    expect(state.aiNotice?.type).toBe("fallback");
  });

  it("uses listAllForeignKeys in bulk without per-table listForeignKeys IPC calls", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    vi.mocked(schemaApi.listAllForeignKeys).mockResolvedValue({
      orders: [
        {
          name: "fk_orders_user_id",
          columns: "user_id",
          referenced_table: "users",
          referenced_columns: "id",
          on_update: "NO ACTION",
          on_delete: "CASCADE",
        },
      ],
    });

    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    expect(schemaApi.listAllForeignKeys).toHaveBeenCalledTimes(1);
    expect(schemaApi.listForeignKeys).not.toHaveBeenCalled();
    expect(store.getState().edges).toHaveLength(1);
    expect(store.getState().edges[0].source).toBe("orders");
    expect(store.getState().edges[0].target).toBe("users");
  });

  it("passes customPrompt to aiArrangeErLayout, records aiPromptHistory, and applies prompt-inferred modes on fallback", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    vi.mocked(erApi.aiArrangeErLayout).mockRejectedValue(
      new Error("AI provider offline")
    );

    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    const prompt = "Group into 2 modules and use compact view with bezier edges";
    await store.getState().arrangeWithAi(prompt);

    expect(erApi.aiArrangeErLayout).toHaveBeenCalledWith(
      expect.any(String),
      prompt
    );

    const state = store.getState();
    expect(state.aiCustomPrompt).toBe(prompt);
    expect(state.aiPromptHistory).toContain(prompt);
    expect(state.viewMode).toBe("compact");
    expect(state.edgeStyle).toBe("bezier");
    expect(state.domainRegions).toHaveLength(2);
    expect(state.aiThinkingSteps[0]).toContain(prompt);
  });

  it("keeps tables blocked by the AI privacy settings out of the layout request", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    vi.mocked(erApi.aiArrangeErLayout).mockRejectedValue(new Error("offline"));
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ai.context_blacklist_tables = ["audit_logs"];
    useSettingsStore.setState({ settings, loaded: true });

    try {
      const store = createErStore();
      await store.getState().loadSchema("conn-1", "postgres", "public");
      await store.getState().arrangeWithAi();

      const sent = vi.mocked(erApi.aiArrangeErLayout).mock.calls[0][0];
      expect(sent).toContain("users");
      expect(sent).not.toContain("audit_logs");
      // The blocked table still appears in the diagram itself.
      expect(store.getState().nodes.some((n) => n.id === "audit_logs")).toBe(true);
    } finally {
      useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
    }
  });

  it("supports clearDomainGroups, expandAllTables, collapseAllTables, and setIsFullscreen", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    vi.mocked(erApi.aiArrangeErLayout).mockRejectedValue(new Error("offline"));

    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");
    await store.getState().arrangeWithAi("Group into 2 modules");
    expect(store.getState().domainRegions).toHaveLength(2);

    store.getState().clearDomainGroups();
    expect(store.getState().domainGroups).toHaveLength(0);
    expect(store.getState().domainRegions).toHaveLength(0);
    expect(store.getState().aiNotice).toBeNull();

    store.getState().expandAllTables();
    expect(store.getState().expandedTables).toHaveLength(4);

    store.getState().collapseAllTables();
    expect(store.getState().expandedTables).toHaveLength(0);

    store.getState().setIsFullscreen(true);
    expect(store.getState().isFullscreen).toBe(true);
    store.getState().setIsFullscreen((prev) => !prev);
    expect(store.getState().isFullscreen).toBe(false);
  });

  it("normalizes persisted legacy/label layoutMode, viewMode, and edgeStyle values on loadSchema", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(
      JSON.stringify({
        nodes: [
          { id: "users", position: { x: 80, y: 80 } },
          { id: "orders", position: { x: 480, y: 80 } },
          { id: "audit_logs", position: { x: 80, y: 420 } },
          { id: "settings", position: { x: 480, y: 420 } },
        ],
        layoutMode: "Hub & Spoke",
        viewMode: "Khóa",
        edgeStyle: "Curved",
        userArranged: true,
      })
    );

    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    const state = store.getState();
    expect(state.layoutMode).toBe("radial");
    expect(state.viewMode).toBe("keys");
    expect(state.edgeStyle).toBe("bezier");
  });

  it("focuses a table's related subgraph, preserves full positions on saveLayout, and restores positions on clearRelationFilter", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(
      JSON.stringify({
        nodes: [
          { id: "users", position: { x: 100, y: 120 } },
          { id: "orders", position: { x: 920, y: 640 } },
          { id: "audit_logs", position: { x: 100, y: 500 } },
          { id: "settings", position: { x: 520, y: 500 } },
        ],
        userArranged: true,
      })
    );

    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    const v0 = store.getState().layoutVersion;
    store.getState().setFocusedTable("orders");

    const focusedState = store.getState();
    expect(focusedState.focusedTableId).toBe("orders");
    expect(focusedState.focusDepth).toBe(1);
    expect(focusedState.layoutVersion).toBe(v0 + 1);
    expect(focusedState.unfilteredPositions).toEqual({
      users: { x: 100, y: 120 },
      orders: { x: 920, y: 640 },
      audit_logs: { x: 100, y: 500 },
      settings: { x: 520, y: 500 },
    });

    // Related nodes (users, orders) were re-arranged cleanly side-by-side
    const usersPos = focusedState.nodes.find((n) => n.id === "users")!.position;
    const ordersPos = focusedState.nodes.find((n) => n.id === "orders")!.position;
    expect(usersPos.x).toBeLessThan(ordersPos.x);
    expect(ordersPos.y).not.toBe(640);

    // Switching focus depth to 'all' increments layoutVersion
    store.getState().setFocusDepth("all");
    expect(store.getState().focusDepth).toBe("all");
    expect(store.getState().layoutVersion).toBe(v0 + 2);

    // Saving layout while in focus mode preserves original unfiltered positions
    vi.mocked(erApi.saveErLayout).mockClear();
    await store.getState().saveLayout();
    expect(erApi.saveErLayout).toHaveBeenCalledTimes(1);
    const savedPayload = JSON.parse(vi.mocked(erApi.saveErLayout).mock.calls[0][1]);
    const savedOrders = savedPayload.nodes.find((n: any) => n.id === "orders");
    expect(savedOrders.position).toEqual({ x: 920, y: 640 });

    // Exiting focus mode restores original positions
    store.getState().clearRelationFilter();
    const restoredState = store.getState();
    expect(restoredState.focusedTableId).toBeNull();
    expect(restoredState.onlyRelatedTables).toBe(false);
    expect(restoredState.unfilteredPositions).toBeNull();
    expect(restoredState.nodes.find((n) => n.id === "orders")!.position).toEqual({
      x: 920,
      y: 640,
    });
  });

  it("supports onlyRelatedTables toggle and toggleFocusedTable", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    const store = createErStore();
    await store.getState().loadSchema("conn-1", "postgres", "public");

    const v0 = store.getState().layoutVersion;
    store.getState().setOnlyRelatedTables(true);
    expect(store.getState().onlyRelatedTables).toBe(true);
    expect(store.getState().layoutVersion).toBe(v0 + 1);
    expect(store.getState().unfilteredPositions).not.toBeNull();

    store.getState().toggleFocusedTable("users");
    expect(store.getState().focusedTableId).toBe("users");

    store.getState().toggleFocusedTable("users");
    expect(store.getState().focusedTableId).toBeNull();

    store.getState().setOnlyRelatedTables(false);
    expect(store.getState().onlyRelatedTables).toBe(false);
    expect(store.getState().unfilteredPositions).toBeNull();
  });
});
