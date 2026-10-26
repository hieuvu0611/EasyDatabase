import { describe, it, expect } from "vitest";
import type { Edge } from "@xyflow/react";
import type { TableSchema } from "./erStore";
import { hasLayoutCollisions } from "./erLayout";
import {
  computeFocusedSubgraphLayout,
  getRelatedTableNames,
} from "./erRelationFocus";

function makeTable(
  name: string,
  colCount = 4,
  fks: { col: string; refTable: string; refCol?: string }[] = []
): TableSchema {
  const columns = Array.from({ length: colCount }, (_, i) => ({
    name: i === 0 ? "id" : `col_${i}`,
    data_type: i === 0 ? "integer" : "varchar(255)",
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

describe("erRelationFocus", () => {
  const users = makeTable("users", 5);
  const categories = makeTable("categories", 4);
  const products = makeTable("products", 5, [
    { col: "category_id", refTable: "categories" },
  ]);
  const orders = makeTable("orders", 6, [{ col: "user_id", refTable: "users" }]);
  const orderItems = makeTable("order_items", 5, [
    { col: "order_id", refTable: "orders" },
    { col: "product_id", refTable: "products" },
  ]);
  const auditLogs = makeTable("audit_logs", 4);
  const settings = makeTable("settings", 3);

  const tablesByName: Record<string, TableSchema> = {
    users,
    categories,
    products,
    orders,
    order_items: orderItems,
    audit_logs: auditLogs,
    settings,
  };
  const allTableNames = Object.keys(tablesByName);

  const edges: Edge[] = [
    {
      id: "e-orders-users",
      source: "orders",
      target: "users",
      sourceHandle: "user_id-right",
      targetHandle: "id-left",
    },
    {
      id: "e-items-orders",
      source: "order_items",
      target: "orders",
      sourceHandle: "order_id-right",
      targetHandle: "id-left",
    },
    {
      id: "e-items-products",
      source: "order_items",
      target: "products",
      sourceHandle: "product_id-right",
      targetHandle: "id-left",
    },
    {
      id: "e-products-categories",
      source: "products",
      target: "categories",
      sourceHandle: "category_id-right",
      targetHandle: "id-left",
    },
  ];

  it("returns all tables when neither focusedTableId nor onlyRelatedTables is set", () => {
    const visible = getRelatedTableNames(allTableNames, edges, {});
    expect([...visible].sort()).toEqual([...allTableNames].sort());
  });

  it("excludes isolated 0-relation tables when onlyRelatedTables is true", () => {
    const visible = getRelatedTableNames(allTableNames, edges, {
      onlyRelatedTables: true,
    });
    expect([...visible].sort()).toEqual(
      ["categories", "order_items", "orders", "products", "users"].sort()
    );
    expect(visible.has("audit_logs")).toBe(false);
    expect(visible.has("settings")).toBe(false);
  });

  it("returns direct 1-hop related tables when focusedTableId is set with focusDepth = 1", () => {
    const visible = getRelatedTableNames(allTableNames, edges, {
      focusedTableId: "orders",
      focusDepth: 1,
    });
    expect([...visible].sort()).toEqual(
      ["order_items", "orders", "users"].sort()
    );
    expect(visible.has("products")).toBe(false);
    expect(visible.has("categories")).toBe(false);
    expect(visible.has("audit_logs")).toBe(false);
  });

  it("returns full connected component when focusedTableId is set with focusDepth = 'all'", () => {
    const visible = getRelatedTableNames(allTableNames, edges, {
      focusedTableId: "orders",
      focusDepth: "all",
    });
    expect([...visible].sort()).toEqual(
      ["categories", "order_items", "orders", "products", "users"].sort()
    );
    expect(visible.has("audit_logs")).toBe(false);
  });

  it("re-layouts only the focused subgraph without collisions in hierarchical and radial modes", () => {
    const visibleSet = getRelatedTableNames(allTableNames, edges, {
      focusedTableId: "orders",
      focusDepth: 1,
    });

    const hierPositions = computeFocusedSubgraphLayout({
      tablesByName,
      visibleTableNames: visibleSet,
      edges,
      layoutMode: "hierarchical",
      viewMode: "all",
      expandedTables: new Set(),
      showInferredEdges: true,
      focusedTableId: "orders",
    });

    expect(Object.keys(hierPositions).sort()).toEqual([
      "order_items",
      "orders",
      "users",
    ]);
    // Parent (users) -> Focused (orders) -> Child (order_items) left-to-right
    expect(hierPositions.users.x).toBeLessThan(hierPositions.orders.x);
    expect(hierPositions.orders.x).toBeLessThan(hierPositions.order_items.x);

    const hierNodes = Object.entries(hierPositions).map(([id, position]) => ({
      id,
      position,
    }));
    expect(hasLayoutCollisions(hierNodes, tablesByName, "all")).toBe(false);

    const radialPositions = computeFocusedSubgraphLayout({
      tablesByName,
      visibleTableNames: visibleSet,
      edges,
      layoutMode: "radial",
      viewMode: "all",
      expandedTables: new Set(),
      showInferredEdges: true,
      focusedTableId: "orders",
    });
    const radialNodes = Object.entries(radialPositions).map(
      ([id, position]) => ({
        id,
        position,
      })
    );
    expect(hasLayoutCollisions(radialNodes, tablesByName, "all")).toBe(false);
  });
});
