import { describe, it, expect } from "vitest";
import { moveTab, togglePin, idsToClose, nextActiveId } from "./tabOps";

const tabs = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
const ids = (list: { id: string }[]) => list.map((t) => t.id);

describe("moveTab", () => {
  it("moves a tab to the target position", () => {
    expect(ids(moveTab(tabs, "a", "c"))).toEqual(["b", "c", "a", "d"]);
    expect(ids(moveTab(tabs, "d", "b"))).toEqual(["a", "d", "b", "c"]);
  });

  it("refuses to move across the pinned boundary", () => {
    const mixed = [{ id: "p", pinned: true }, { id: "x" }];
    expect(moveTab(mixed, "x", "p")).toBe(mixed);
  });
});

describe("togglePin", () => {
  it("pins a tab and moves it before unpinned tabs", () => {
    const result = togglePin(tabs, "c");
    expect(ids(result)).toEqual(["c", "a", "b", "d"]);
    expect(result[0].pinned).toBe(true);
  });

  it("unpins a tab back after the pinned group", () => {
    const pinned = togglePin(togglePin(tabs, "c"), "d");
    expect(ids(togglePin(pinned, "c"))).toEqual(["d", "c", "a", "b"]);
  });
});

describe("idsToClose", () => {
  const withPin = [{ id: "p", pinned: true }, ...tabs];

  it("closes others and to-the-right while sparing pinned tabs", () => {
    expect(idsToClose(withPin, "b", "others")).toEqual(["a", "c", "d"]);
    expect(idsToClose(withPin, "b", "right")).toEqual(["c", "d"]);
    expect(idsToClose(withPin, "b", "all")).toEqual(["a", "b", "c", "d"]);
  });

  it("closes a pinned tab when targeted directly", () => {
    expect(idsToClose(withPin, "p", "self")).toEqual(["p"]);
  });
});

describe("nextActiveId", () => {
  it("keeps the active tab when it survives", () => {
    expect(nextActiveId(tabs, "a", ["c"])).toBe("a");
  });

  it("activates the right neighbour, then the left one", () => {
    expect(nextActiveId(tabs, "b", ["b"])).toBe("c");
    expect(nextActiveId(tabs, "d", ["d"])).toBe("c");
    expect(nextActiveId(tabs, "c", ["c", "d"])).toBe("b");
  });

  it("returns null when everything closes", () => {
    expect(nextActiveId(tabs, "a", ["a", "b", "c", "d"])).toBeNull();
  });
});
