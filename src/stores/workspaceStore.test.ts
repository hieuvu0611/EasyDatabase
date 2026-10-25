import { describe, it, expect, beforeEach } from "vitest";
import { useWorkspaceStore, objectViewOf, type OpenObject } from "./workspaceStore";

const pg: OpenObject = { id: "c1:a", connId: "c1", table: "a", label: "a", engine: "postgres" };
const other: OpenObject = { ...pg, id: "c1:b", table: "b", label: "b" };
const mongo: OpenObject = { ...pg, id: "c2:docs", engine: "mongodb" };

describe("object views", () => {
  beforeEach(() => useWorkspaceStore.setState({ objectViews: new Map() }));

  it("defaults to table for SQL engines and tree for mongodb", () => {
    const views = useWorkspaceStore.getState().objectViews;
    expect(objectViewOf(views, pg)).toBe("table");
    expect(objectViewOf(views, mongo)).toBe("tree");
  });

  it("keeps each table's view independent", () => {
    useWorkspaceStore.getState().setObjectView(pg.id, "indexes");

    const views = useWorkspaceStore.getState().objectViews;
    expect(objectViewOf(views, pg)).toBe("indexes");
    expect(objectViewOf(views, other)).toBe("table");
  });
});

describe("tab management", () => {
  const c: OpenObject = { ...pg, id: "c1:c", table: "c", label: "c" };
  beforeEach(() =>
    useWorkspaceStore.setState({
      openObjects: [pg, other, c],
      activeObjectId: other.id,
      objectViews: new Map([[other.id, "indexes"]]),
      rowCounts: new Map([[other.id, 10]]),
    })
  );

  it("activates the right neighbour and drops per-tab state when closing", () => {
    useWorkspaceStore.getState().closeObject(other.id);

    const s = useWorkspaceStore.getState();
    expect(s.openObjects.map((o) => o.id)).toEqual([pg.id, c.id]);
    expect(s.activeObjectId).toBe(c.id);
    expect(s.objectViews.has(other.id)).toBe(false);
    expect(s.rowCounts.has(other.id)).toBe(false);
  });

  it("pins a tab to the front and reorders tabs", () => {
    useWorkspaceStore.getState().togglePinObject(c.id);
    useWorkspaceStore.getState().moveObject(other.id, pg.id);

    expect(useWorkspaceStore.getState().openObjects.map((o) => o.id)).toEqual([c.id, other.id, pg.id]);
  });
});
