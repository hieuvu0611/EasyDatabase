import { describe, it, expect } from "vitest";
import { tableObject, consoleObject, erObject, compareObject, getTabContextBadge, type TabConnectionInfo } from "./workspaceObjects";

const pg = { id: "c1", db_type: "postgres" as const };
const my = { id: "c2", db_type: "mysql" as const };

describe("workspaceObjects", () => {
  it("builds namespaced table ids exactly like the Explorer tree", () => {
    expect(tableObject(pg, "users", "sales")).toEqual({
      id: "c1:sales:users", connId: "c1", table: "users", label: "users", engine: "postgres", database: "sales",
    });
  });
  it("builds flat table ids without a database", () => {
    expect(tableObject(my, "orders").id).toBe("c2:orders");
    expect(tableObject(my, "orders").database).toBeUndefined();
  });
  it("defaults console namespace to public for postgres and default otherwise", () => {
    expect(consoleObject(pg, "Console: pg").id).toBe("console:c1:public");
    expect(consoleObject(my, "Console: my").id).toBe("console:c2:default");
    expect(consoleObject(pg, "x", "sales").id).toBe("console:c1:sales");
    expect(consoleObject(pg, "x", "sales").database).toBe("sales");
    expect(consoleObject(pg, "x").type).toBe("sql-console");
  });
  it("builds ER ids per connection or per namespace", () => {
    expect(erObject(pg, "ER")).toMatchObject({ id: "er:c1:public", database: "public" });
    expect(erObject(pg, "ER", "sales")).toMatchObject({ id: "er:c1:sales", database: "sales", type: "er-diagram" });
    expect(erObject(my, "ER", undefined, "shop")).toMatchObject({ id: "er:c2:shop", database: "shop" });
  });
  it("builds compare ids per connection", () => {
    expect(compareObject(pg, "Compare")).toMatchObject({ id: "compare:c1", type: "compare-sync" });
  });

  describe("getTabContextBadge", () => {
    it("distinguishes identical table names across different schemas on the same connection", () => {
      const conns: TabConnectionInfo[] = [{ id: "c1", name: "Local PG" }];
      const t1 = tableObject(pg, "users", "public");
      const t2 = tableObject(pg, "users", "audit");
      const open = [t1, t2];

      expect(getTabContextBadge(t1, open, conns, 1)).toBe("public");
      expect(getTabContextBadge(t2, open, conns, 1)).toBe("audit");
    });

    it("distinguishes identical table names across two different connections", () => {
      const conns: TabConnectionInfo[] = [
        { id: "c1", name: "Dev DB", database: "app" },
        { id: "c2", name: "Prod DB", database: "app" },
      ];
      const t1 = tableObject(pg, "users", "public");
      const t2 = tableObject({ id: "c2", db_type: "postgres" }, "users", "public");
      const open = [t1, t2];

      expect(getTabContextBadge(t1, open, conns, 2)).toBe("Dev DB · public");
      expect(getTabContextBadge(t2, open, conns, 2)).toBe("Prod DB · public");
    });

    it("disambiguates connections that share the exact same connection name using host:port", () => {
      const conns: TabConnectionInfo[] = [
        { id: "c1", name: "shop_db", host: "localhost", port: 5432 },
        { id: "c2", name: "shop_db", host: "10.0.1.15", port: 5432 },
      ];
      const t1 = tableObject(pg, "users", "public");
      const t2 = tableObject({ id: "c2", db_type: "postgres" }, "users", "public");
      const open = [t1, t2];

      expect(getTabContextBadge(t1, open, conns, 2)).toBe("shop_db (localhost:5432) · public");
      expect(getTabContextBadge(t2, open, conns, 2)).toBe("shop_db (10.0.1.15:5432) · public");
    });
  });
});
