import { describe, it, expect } from "vitest";
import type { QueryResult } from "./types";
import {
  buildColumnIndex,
  cellAt,
  cellByName,
  uniqueColumnKeys,
  rowToObject,
  rowsToObjects,
  objectToRow,
  withCellUpdated,
  toCsv,
} from "./resultSet";

const dup: QueryResult = {
  columns: ["id", "id", "name"],
  rows: [[1, 2, "a"], [3, 4, null]],
  rows_affected: null,
};

describe("resultSet", () => {
  it("buildColumnIndex maps each name to its first position", () => {
    const index = buildColumnIndex(dup.columns);
    expect(index.get("id")).toBe(0);
    expect(index.get("name")).toBe(2);
    expect(index.has("missing")).toBe(false);
  });

  it("cellAt / cellByName read positionally and return undefined when absent", () => {
    const index = buildColumnIndex(dup.columns);
    expect(cellAt(dup.rows[0], 1)).toBe(2);
    expect(cellAt(undefined, 0)).toBeUndefined();
    expect(cellByName(dup.rows[1], index, "name")).toBeNull();
    expect(cellByName(dup.rows[1], index, "missing")).toBeUndefined();
  });

  it("uniqueColumnKeys suffixes duplicates without colliding", () => {
    expect(uniqueColumnKeys(["id", "id", "name"])).toEqual(["id", "id_2", "name"]);
    expect(uniqueColumnKeys(["id", "id_2", "id"])).toEqual(["id", "id_2", "id_3"]);
  });

  it("rowsToObjects is lossless on duplicate names", () => {
    expect(rowsToObjects(dup)).toEqual([
      { id: 1, id_2: 2, name: "a" },
      { id: 3, id_2: 4, name: null },
    ]);
    expect(rowToObject(["a"], [1])).toEqual({ a: 1 });
  });

  it("objectToRow aligns an object with columns", () => {
    expect(objectToRow(["b", "a", "c"], { a: 1, b: 2 })).toEqual([2, 1, undefined]);
  });

  it("withCellUpdated replaces one cell immutably", () => {
    const next = withCellUpdated(dup, 1, "name", "z");
    expect(next.rows[1]).toEqual([3, 4, "z"]);
    expect(next.rows[0]).toBe(dup.rows[0]);
    expect(dup.rows[1]).toEqual([3, 4, null]);
  });

  it("withCellUpdated appends a new column padded with null", () => {
    const next = withCellUpdated(dup, 0, "extra", true);
    expect(next.columns).toEqual(["id", "id", "name", "extra"]);
    expect(next.rows).toEqual([[1, 2, "a", true], [3, 4, null, null]]);
    expect(dup.columns).toHaveLength(3);
  });

  it("toCsv quotes fields, JSON-encodes objects and blanks nulls", () => {
    const csv = toCsv(["a", "b"], [["x\"y", { k: 1 }], [null, "l1\nl2"]]);
    expect(csv).toBe('a,b\n"x""y","{""k"":1}"\n"","l1 l2"');
  });
});
