import { describe, it, expect } from "vitest";
import type { TableSchema } from "./erStore";
import {
  analyzeTableColumns,
  buildHeuristicDomains,
  computeCleanLayout,
  computeDomainClusterLayout,
  estimateNodeDimensions,
  formatColumnType,
  getColumnAnchorOffsetY,
  hasLayoutCollisions,
  inferImplicitRelationsFromSchema,
  normalizeErEdgeStyle,
  normalizeErLayoutMode,
  normalizeErViewMode,
  parseErLayoutPromptHints,
  resolveOptimalEdgeHandles,
} from "./erLayout";

function makeTable(
  name: string,
  colCount = 4,
  fks: { col: string; refTable: string; refCol?: string }[] = []
): TableSchema {
  const columns = Array.from({ length: colCount }, (_, i) => ({
    name: i === 0 ? "id" : `col_${i}`,
    data_type: i === 0 ? "integer" : "character varying(255)",
    nullable: i !== 0,
    is_pk: i === 0,
  }));

  for (const fk of fks) {
    if (!columns.some((c) => c.name === fk.col)) {
      columns.push({
        name: fk.col,
        data_type: "integer",
        nullable: false,
        is_pk: false,
      });
    }
  }

  return {
    name,
    columns,
    foreignKeys: fks.map((fk, idx) => ({
      name: `fk_${name}_${idx}`,
      columns: fk.col,
      referenced_table: fk.refTable,
      referenced_columns: fk.refCol || "id",
    })),
    indexes: [
      {
        name: `pk_${name}`,
        columns: "id",
        is_unique: true,
        index_type: "PRIMARY",
      },
    ],
  };
}

describe("erLayout", () => {
  it("formats verbose SQL data types into concise labels", () => {
    expect(formatColumnType("character varying(255)")).toBe("varchar(255)");
    expect(formatColumnType("timestamp without time zone")).toBe("timestamp");
    expect(formatColumnType("timestamp with time zone")).toBe("timestamptz");
    expect(formatColumnType("double precision")).toBe("float8");
    expect(formatColumnType("boolean")).toBe("bool");
  });

  it("prioritizes PK and FK columns first and collapses large tables in 'all' mode", () => {
    const table = makeTable("orders", 15, [{ col: "user_id", refTable: "users" }]);
    const analysis = analyzeTableColumns(table, "all", false);

    // PK ('id') and FK ('user_id') must be the first two visible columns
    expect(analysis.visibleColumns[0].name).toBe("id");
    expect(analysis.visibleColumns[1].name).toBe("user_id");
    expect(analysis.visibleColumns.length).toBe(10);
    expect(analysis.hiddenCount).toBe(table.columns.length - 10);

    // When expanded, all columns are visible
    const expanded = analyzeTableColumns(table, "all", true);
    expect(expanded.visibleColumns.length).toBe(table.columns.length);
    expect(expanded.hiddenCount).toBe(0);
  });

  it("places parent tables to the left of child tables in hierarchical mode without overlaps", () => {
    const users = makeTable("users", 18); // tall table (18 cols)
    const categories = makeTable("categories", 16); // tall table (16 cols)
    const products = makeTable("products", 14, [
      { col: "category_id", refTable: "categories" },
    ]);
    const orders = makeTable("orders", 12, [{ col: "user_id", refTable: "users" }]);
    const orderItems = makeTable("order_items", 8, [
      { col: "order_id", refTable: "orders" },
      { col: "product_id", refTable: "products" },
    ]);
    const auditLogs = makeTable("audit_logs", 6);
    const settings = makeTable("settings", 5);
    const flags = makeTable("feature_flags", 4);

    const tables = [
      users,
      categories,
      products,
      orders,
      orderItems,
      auditLogs,
      settings,
      flags,
    ];
    const tableMap = Object.fromEntries(tables.map((t) => [t.name, t]));

    const positions = computeCleanLayout(tables, { mode: "hierarchical" });

    // Parent tables are positioned to the left of their child tables
    expect(positions.users.x).toBeLessThan(positions.orders.x);
    expect(positions.orders.x).toBeLessThan(positions.order_items.x);
    expect(positions.categories.x).toBeLessThan(positions.products.x);

    // Verify zero bounding-box collisions across all tables (including tall 18-col tables)
    const nodes = Object.entries(positions).map(([id, position]) => ({
      id,
      position,
    }));
    expect(hasLayoutCollisions(nodes, tableMap, "all")).toBe(false);
  });

  it("packs standalone/isolated tables into a multi-column grid instead of a single column", () => {
    const standalone = Array.from({ length: 8 }, (_, i) =>
      makeTable(`collection_${i + 1}`, 6)
    );
    const positions = computeCleanLayout(standalone, {
      mode: "hierarchical",
      inferImplicitRelations: false,
    });

    const uniqueX = new Set(Object.values(positions).map((p) => p.x));
    expect(uniqueX.size).toBeGreaterThanOrEqual(2);

    const tableMap = Object.fromEntries(standalone.map((t) => [t.name, t]));
    const nodes = Object.entries(positions).map(([id, position]) => ({
      id,
      position,
    }));
    expect(hasLayoutCollisions(nodes, tableMap, "all")).toBe(false);
  });

  it("handles cyclic and self-referencing foreign keys safely without infinite loops", () => {
    const emp = makeTable("employees", 5, [
      { col: "manager_id", refTable: "employees" },
      { col: "dept_id", refTable: "departments" },
    ]);
    const dept = makeTable("departments", 5, [
      { col: "lead_id", refTable: "employees" },
    ]);

    const positions = computeCleanLayout([emp, dept], { mode: "hierarchical" });
    expect(positions.employees).toBeDefined();
    expect(positions.departments).toBeDefined();
  });

  it("infers implicit relationships from *_id and *Id naming conventions", () => {
    const users = makeTable("users", 3);
    const posts: TableSchema = {
      name: "posts",
      columns: [
        { name: "_id", data_type: "ObjectId", nullable: false, is_pk: true },
        { name: "user_id", data_type: "ObjectId", nullable: false, is_pk: false },
      ],
      foreignKeys: [],
      indexes: [],
    };

    const inferred = inferImplicitRelationsFromSchema([users, posts]);
    expect(inferred).toHaveLength(1);
    expect(inferred[0]).toMatchObject({
      sourceTable: "posts",
      sourceCol: "user_id",
      targetTable: "users",
      targetCol: "id",
    });
  });

  it("detects legacy single-column stacks and overlapping nodes via hasLayoutCollisions", () => {
    const t1 = makeTable("t1", 12);
    const t2 = makeTable("t2", 12);
    const t3 = makeTable("t3", 12);
    const t4 = makeTable("t4", 12);
    const tables = { t1, t2, t3, t4 };

    // Legacy single-column stack at x = 50
    const legacySaved = [
      { id: "t1", position: { x: 50, y: 50 } },
      { id: "t2", position: { x: 50, y: 350 } },
      { id: "t3", position: { x: 50, y: 650 } },
      { id: "t4", position: { x: 50, y: 950 } },
    ];
    expect(hasLayoutCollisions(legacySaved, tables, "all")).toBe(true);
  });

  it("selects facing left/right handles dynamically based on node X coordinates", () => {
    const users = makeTable("users", 3);
    const orders = makeTable("orders", 3, [{ col: "user_id", refTable: "users" }]);

    // Case 1: users (target) is on the LEFT (x=60), orders (source) is on the RIGHT (x=520)
    const nodesRightToLeft = [
      { id: "users", position: { x: 60, y: 60 }, data: { tableSchema: users } },
      { id: "orders", position: { x: 520, y: 60 }, data: { tableSchema: orders } },
    ];
    const edges = [
      {
        id: "e1",
        source: "orders",
        sourceHandle: "user_id-right",
        target: "users",
        targetHandle: "id-left",
      },
    ];

    const routed1 = resolveOptimalEdgeHandles(nodesRightToLeft as any, edges as any);
    // Since orders is to the right of users, it should exit orders LEFT and enter users RIGHT
    expect(routed1[0].sourceHandle).toBe("user_id-left-src");
    expect(routed1[0].targetHandle).toBe("id-right-tgt");

    // Case 2: orders (source) dragged to the LEFT of users (target)
    const nodesLeftToRight = [
      { id: "users", position: { x: 520, y: 60 }, data: { tableSchema: users } },
      { id: "orders", position: { x: 60, y: 60 }, data: { tableSchema: orders } },
    ];
    const routed2 = resolveOptimalEdgeHandles(nodesLeftToRight as any, edges as any);
    expect(routed2[0].sourceHandle).toBe("user_id-right");
    expect(routed2[0].targetHandle).toBe("id-left");

    // Case 3: Compact mode falls back to header handles so edges never detach
    const routedCompact = resolveOptimalEdgeHandles(
      nodesLeftToRight as any,
      edges as any,
      "compact"
    );
    expect(routedCompact[0].sourceHandle).toBe("__header-right");
    expect(routedCompact[0].targetHandle).toBe("__header-left");
  });

  it("supports grid and radial layout modes with zero collisions", () => {
    const tables = [
      makeTable("users", 8),
      makeTable("orders", 10, [{ col: "user_id", refTable: "users" }]),
      makeTable("payments", 7, [{ col: "order_id", refTable: "orders" }]),
      makeTable("invoices", 6, [{ col: "order_id", refTable: "orders" }]),
      makeTable("shipments", 9, [{ col: "order_id", refTable: "orders" }]),
      makeTable("logs", 5),
    ];
    const tableMap = Object.fromEntries(tables.map((t) => [t.name, t]));

    for (const mode of ["grid", "radial"] as const) {
      const pos = computeCleanLayout(tables, { mode });
      const nodes = Object.entries(pos).map(([id, position]) => ({
        id,
        position,
      }));
      expect(hasLayoutCollisions(nodes, tableMap, "all")).toBe(false);
    }

    const dimCompact = estimateNodeDimensions(tables[1], { viewMode: "compact" });
    const dimAll = estimateNodeDimensions(tables[1], { viewMode: "all" });
    expect(dimCompact.height).toBeLessThan(dimAll.height);
  });

  it("preserves edge and array references when routing is unchanged and scopes updates via onlyForNodeId", () => {
    const users = makeTable("users", 3);
    const orders = makeTable("orders", 3, [{ col: "user_id", refTable: "users" }]);
    const payments = makeTable("payments", 3, [{ col: "order_id", refTable: "orders" }]);

    const nodes = [
      { id: "users", position: { x: 60, y: 60 }, data: { tableSchema: users } },
      { id: "orders", position: { x: 520, y: 60 }, data: { tableSchema: orders } },
      { id: "payments", position: { x: 980, y: 60 }, data: { tableSchema: payments } },
    ];
    const rawEdges = [
      {
        id: "e_orders_users",
        type: "smoothstep",
        source: "orders",
        sourceHandle: "user_id-left-src",
        target: "users",
        targetHandle: "id-right-tgt",
      },
      {
        id: "e_payments_orders",
        type: "smoothstep",
        source: "payments",
        sourceHandle: "order_id-left-src",
        target: "orders",
        targetHandle: "id-right-tgt",
      },
    ];

    const initialEdges = resolveOptimalEdgeHandles(
      nodes as any,
      rawEdges as any,
      "all",
      new Set<string>(),
      "smoothstep"
    );

    // Calling resolveOptimalEdgeHandles when handles are already optimal returns exact same array reference
    const unchanged = resolveOptimalEdgeHandles(
      nodes as any,
      initialEdges as any,
      "all",
      new Set<string>(),
      "smoothstep"
    );
    expect(unchanged).toBe(initialEdges);

    // Move payments to the left of orders (x=100), scoping onlyForNodeId="payments"
    const movedNodes = [
      nodes[0],
      nodes[1],
      { ...nodes[2], position: { x: 100, y: 60 } },
    ];
    const scoped = resolveOptimalEdgeHandles(
      movedNodes as any,
      initialEdges as any,
      "all",
      new Set<string>(),
      "smoothstep",
      "payments"
    );
    expect(scoped).not.toBe(initialEdges);
    // Unrelated edge (orders -> users) keeps exact object reference
    expect(scoped[0]).toBe(initialEdges[0]);
    // Connected edge (payments -> orders) updates handles
    expect(scoped[1].sourceHandle).toBe("order_id-right");
    expect(scoped[1].targetHandle).toBe("id-left");
  });

  it("clusters tables into semantic domains with zero collisions and deterministic column anchors", () => {
    const tables = [
      makeTable("users", 5),
      makeTable("user_roles", 4, [{ col: "user_id", refTable: "users" }]),
      makeTable("orders", 6, [{ col: "user_id", refTable: "users" }]),
      makeTable("payments", 5, [{ col: "order_id", refTable: "orders" }]),
      makeTable("products", 5),
      makeTable("audit_logs", 4),
    ];

    const domains = buildHeuristicDomains(tables);
    expect(domains.length).toBeGreaterThanOrEqual(3);

    const clustered = computeDomainClusterLayout(tables, domains);
    expect(Object.keys(clustered.positions)).toHaveLength(tables.length);
    expect(clustered.domainRegions.length).toBe(domains.length);

    const tableMap = Object.fromEntries(tables.map((t) => [t.name, t]));
    const nodes = Object.entries(clustered.positions).map(([id, position]) => ({
      id,
      position,
    }));
    expect(hasLayoutCollisions(nodes, tableMap, "all")).toBe(false);

    // Column anchor Y-offset is deterministic and distinct per visible column
    const idY = getColumnAnchorOffsetY(tables[2], "id", "all", false);
    const fkY = getColumnAnchorOffsetY(tables[2], "user_id", "all", false);
    expect(fkY).toBeGreaterThan(idY);
    expect(getColumnAnchorOffsetY(tables[2], "id", "compact", false)).toBe(22);
  });

  it("parses English and Vietnamese prompt hints for layoutMode, viewMode, edgeStyle, focusTables, and targetDomainCount", () => {
    const tableNames = ["users", "orders", "payments", "audit_logs"];

    const enHints = parseErLayoutPromptHints(
      "Group into 2 modules around orders and users using radial hub layout, compact view, and bezier curved edges. Isolate audit logs.",
      tableNames
    );
    expect(enHints.layoutMode).toBe("radial");
    expect(enHints.viewMode).toBe("compact");
    expect(enHints.edgeStyle).toBe("bezier");
    expect(enHints.targetDomainCount).toBe(2);
    expect(enHints.focusTables).toEqual(["orders", "users"]);
    expect(enHints.isolateSystemTables).toBe(true);

    const viHints = parseErLayoutPromptHints(
      "Chia thành 3 phân hệ dạng lưới gọn, chỉ hiện khóa và dùng đường thẳng, tách riêng bảng phụ hệ thống حول users",
      tableNames
    );
    expect(viHints.layoutMode).toBe("grid");
    expect(viHints.viewMode).toBe("keys");
    expect(viHints.edgeStyle).toBe("straight");
    expect(viHints.targetDomainCount).toBe(3);
    expect(viHints.focusTables).toEqual(["users"]);
    expect(viHints.isolateSystemTables).toBe(true);
  });

  it("honors customPrompt focusTables and targetDomainCount in buildHeuristicDomains", () => {
    const tables = [
      makeTable("users", 5),
      makeTable("user_roles", 4, [{ col: "user_id", refTable: "users" }]),
      makeTable("orders", 6, [{ col: "user_id", refTable: "users" }]),
      makeTable("payments", 5, [{ col: "order_id", refTable: "orders" }]),
      makeTable("products", 5),
      makeTable("audit_logs", 4),
    ];

    const twoDomains = buildHeuristicDomains(
      tables,
      [],
      "Group into 2 modules and focus on orders"
    );
    expect(twoDomains).toHaveLength(2);
    expect(twoDomains[0].tables).toContain("orders");
    expect(twoDomains[0].table_tiers?.orders).toBe(0);
    expect(twoDomains[0].reason).toBeTruthy();
  });

  it("normalizes raw/localized/legacy layoutMode, viewMode, and edgeStyle values and respects mode in computeDomainClusterLayout", () => {
    expect(normalizeErLayoutMode("Hub & Spoke")).toBe("radial");
    expect(normalizeErLayoutMode("hub-and-spoke")).toBe("radial");
    expect(normalizeErLayoutMode("Tâm & Nhánh")).toBe("radial");
    expect(normalizeErLayoutMode("Compact Grid")).toBe("grid");
    expect(normalizeErLayoutMode("compact_grid")).toBe("grid");
    expect(normalizeErLayoutMode("Lưới gọn")).toBe("grid");
    expect(normalizeErLayoutMode("flow")).toBe("hierarchical");
    expect(normalizeErLayoutMode("unknown_value", "grid")).toBe("grid");

    expect(normalizeErViewMode("Khóa")).toBe("keys");
    expect(normalizeErViewMode("minimal")).toBe("compact");
    expect(normalizeErViewMode("Tất cả")).toBe("all");

    expect(normalizeErEdgeStyle("Orthogonal")).toBe("smoothstep");
    expect(normalizeErEdgeStyle("Curved")).toBe("bezier");
    expect(normalizeErEdgeStyle("Thẳng")).toBe("straight");

    const tables = [
      makeTable("users", 5),
      makeTable("orders", 5, [{ col: "user_id", refTable: "users" }]),
      makeTable("payments", 5, [{ col: "order_id", refTable: "orders" }]),
      makeTable("invoices", 5, [{ col: "order_id", refTable: "orders" }]),
    ];
    const domains = [
      {
        name: "Commerce",
        color: "#10b981",
        tables: ["users", "orders", "payments", "invoices"],
        table_tiers: { users: 0, orders: 1, payments: 2, invoices: 2 },
      },
    ];

    const gridClustered = computeDomainClusterLayout(tables, domains, {
      mode: "grid",
    });
    const radialClustered = computeDomainClusterLayout(tables, domains, {
      mode: "radial",
    });

    expect(Object.keys(gridClustered.positions)).toHaveLength(4);
    expect(Object.keys(radialClustered.positions)).toHaveLength(4);
    expect(gridClustered.positions).not.toEqual(radialClustered.positions);
  });
});
