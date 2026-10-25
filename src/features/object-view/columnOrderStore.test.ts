import { describe, it, expect, beforeEach } from "vitest";
import {
  getSavedColumnOrder,
  saveColumnOrder,
  resetColumnOrder,
  reorderColumns,
  moveColumnUp,
  moveColumnDown,
  moveColumnToPosition,
  makeColumnOrderKey,
  getPinnedColumns,
  savePinnedColumns,
  togglePinnedColumn,
  getColumnColors,
  saveColumnColors,
  setColumnColor,
  resetPinnedAndColors,
  MAX_PINNED_COLUMNS,
} from "./columnOrderStore";

describe("columnOrderStore", () => {
  const connId = "conn-1";
  const table = "users";
  const defaultCols = ["id", "username", "email", "created_at"];

  beforeEach(() => {
    localStorage.clear();
  });

  it("returns default columns when nothing is saved", () => {
    expect(getSavedColumnOrder(connId, table, defaultCols)).toEqual(defaultCols);
  });

  it("saves and retrieves custom column order", () => {
    const customOrder = ["email", "id", "created_at", "username"];
    saveColumnOrder(connId, table, customOrder);
    expect(getSavedColumnOrder(connId, table, defaultCols)).toEqual(customOrder);
  });

  it("automatically resets and discards saved order if columns count mismatches", () => {
    // Saved with 4 columns
    const customOrder = ["email", "id", "created_at", "username"];
    saveColumnOrder(connId, table, customOrder);

    // Schema now has 5 columns (a new column 'avatar' was added)
    const newSchema = [...defaultCols, "avatar"];
    const result = getSavedColumnOrder(connId, table, newSchema);

    // Expect fallback to newSchema and localStorage cleared
    expect(result).toEqual(newSchema);
    expect(localStorage.getItem(makeColumnOrderKey(connId, table))).toBeNull();
  });

  it("automatically resets and discards saved order if a column was renamed/dropped", () => {
    // Saved with original columns
    const customOrder = ["email", "id", "created_at", "username"];
    saveColumnOrder(connId, table, customOrder);

    // Schema renamed 'username' to 'user_name'
    const modifiedSchema = ["id", "user_name", "email", "created_at"];
    const result = getSavedColumnOrder(connId, table, modifiedSchema);

    // Expect fallback to modifiedSchema and localStorage cleared
    expect(result).toEqual(modifiedSchema);
    expect(localStorage.getItem(makeColumnOrderKey(connId, table))).toBeNull();
  });

  it("resets column order explicitly", () => {
    const customOrder = ["email", "id", "created_at", "username"];
    saveColumnOrder(connId, table, customOrder);
    resetColumnOrder(connId, table);
    expect(getSavedColumnOrder(connId, table, defaultCols)).toEqual(defaultCols);
  });

  describe("reorderColumns", () => {
    it("moves column forward", () => {
      const result = reorderColumns(["a", "b", "c", "d"], "a", "c");
      expect(result).toEqual(["b", "c", "a", "d"]);
    });

    it("moves column backward", () => {
      const result = reorderColumns(["a", "b", "c", "d"], "d", "a");
      expect(result).toEqual(["d", "a", "b", "c"]);
    });

    it("returns same array if source equals target", () => {
      const original = ["a", "b", "c"];
      expect(reorderColumns(original, "b", "b")).toEqual(original);
    });

    it("returns same array if column is not found", () => {
      const original = ["a", "b", "c"];
      expect(reorderColumns(original, "z", "b")).toEqual(original);
    });
  });

  describe("moveColumnUp", () => {
    it("moves column up by one position", () => {
      expect(moveColumnUp(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    });

    it("does nothing if already at the top", () => {
      expect(moveColumnUp(["a", "b", "c"], "a")).toEqual(["a", "b", "c"]);
    });

    it("does nothing if column does not exist", () => {
      expect(moveColumnUp(["a", "b", "c"], "x")).toEqual(["a", "b", "c"]);
    });
  });

  describe("moveColumnDown", () => {
    it("moves column down by one position", () => {
      expect(moveColumnDown(["a", "b", "c"], "b")).toEqual(["a", "c", "b"]);
    });

    it("does nothing if already at the bottom", () => {
      expect(moveColumnDown(["a", "b", "c"], "c")).toEqual(["a", "b", "c"]);
    });

    it("does nothing if column does not exist", () => {
      expect(moveColumnDown(["a", "b", "c"], "x")).toEqual(["a", "b", "c"]);
    });
  });

  describe("moveColumnToPosition", () => {
    it("moves column to target index", () => {
      expect(moveColumnToPosition(["a", "b", "c", "d"], "a", 2)).toEqual(["b", "c", "a", "d"]);
      expect(moveColumnToPosition(["a", "b", "c", "d"], "d", 0)).toEqual(["d", "a", "b", "c"]);
    });

    it("clamps target index within bounds", () => {
      expect(moveColumnToPosition(["a", "b", "c"], "a", 99)).toEqual(["b", "c", "a"]);
      expect(moveColumnToPosition(["a", "b", "c"], "c", -5)).toEqual(["c", "a", "b"]);
    });

    it("does nothing if column does not exist or already at target index", () => {
      expect(moveColumnToPosition(["a", "b", "c"], "x", 1)).toEqual(["a", "b", "c"]);
      expect(moveColumnToPosition(["a", "b", "c"], "b", 1)).toEqual(["a", "b", "c"]);
    });
  });

  describe("pinned columns", () => {
    it("returns empty array when nothing is pinned", () => {
      expect(getPinnedColumns(connId, table, defaultCols)).toEqual([]);
    });

    it("saves and retrieves pinned columns", () => {
      savePinnedColumns(connId, table, ["id", "username"]);
      expect(getPinnedColumns(connId, table, defaultCols)).toEqual(["id", "username"]);
    });

    it("filters out pinned columns that do not exist in actualColumns", () => {
      savePinnedColumns(connId, table, ["id", "deleted_col", "username"]);
      expect(getPinnedColumns(connId, table, defaultCols)).toEqual(["id", "username"]);
    });

    it("clamps pinned columns to MAX_PINNED_COLUMNS", () => {
      savePinnedColumns(connId, table, ["c1", "c2", "c3", "c4", "c5", "c6", "c7"]);
      const allCols = ["c1", "c2", "c3", "c4", "c5", "c6", "c7"];
      expect(getPinnedColumns(connId, table, allCols).length).toBe(MAX_PINNED_COLUMNS);
    });

    it("toggles pinned column on and off", () => {
      const res1 = togglePinnedColumn(connId, table, "id", defaultCols);
      expect(res1.pinned).toEqual(["id"]);
      expect(res1.error).toBeUndefined();

      const res2 = togglePinnedColumn(connId, table, "id", defaultCols);
      expect(res2.pinned).toEqual([]);
    });

    it("prevents pinning more than maxPinned limit", () => {
      savePinnedColumns(connId, table, ["c1", "c2", "c3", "c4", "c5"]);
      const allCols = ["c1", "c2", "c3", "c4", "c5", "c6"];
      const res = togglePinnedColumn(connId, table, "c6", allCols);
      expect(res.error).toBe("LIMIT_REACHED");
      expect(res.pinned.length).toBe(5);
    });
  });

  describe("column colors", () => {
    it("returns empty object when no colors are saved", () => {
      expect(getColumnColors(connId, table, defaultCols)).toEqual({});
    });

    it("saves and retrieves column colors", () => {
      saveColumnColors(connId, table, { id: "blue", email: "emerald" });
      expect(getColumnColors(connId, table, defaultCols)).toEqual({ id: "blue", email: "emerald" });
    });

    it("filters out colors for columns not in actualColumns", () => {
      saveColumnColors(connId, table, { id: "blue", ghost: "rose" });
      expect(getColumnColors(connId, table, defaultCols)).toEqual({ id: "blue" });
    });

    it("sets and unsets column color", () => {
      setColumnColor(connId, table, "id", "amber", defaultCols);
      expect(getColumnColors(connId, table, defaultCols)).toEqual({ id: "amber" });

      setColumnColor(connId, table, "id", null, defaultCols);
      expect(getColumnColors(connId, table, defaultCols)).toEqual({});
    });

    it("resets pinned and colors", () => {
      savePinnedColumns(connId, table, ["id"]);
      saveColumnColors(connId, table, { id: "blue" });

      resetPinnedAndColors(connId, table);
      expect(getPinnedColumns(connId, table, defaultCols)).toEqual([]);
      expect(getColumnColors(connId, table, defaultCols)).toEqual({});
    });
  });
});
