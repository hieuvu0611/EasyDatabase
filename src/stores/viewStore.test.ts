import { describe, it, expect } from "vitest";
import { toHistoryEntry } from "./viewStore";

describe("toHistoryEntry", () => {
  it("migrates legacy string entries", () => {
    expect(toHistoryEntry("SELECT 1")).toEqual([{ sql: "SELECT 1" }]);
  });
  it("keeps sql and connId from new entries", () => {
    expect(toHistoryEntry({ sql: "SELECT 2", connId: "c1" })).toEqual([{ sql: "SELECT 2", connId: "c1" }]);
  });
  it("drops malformed entries", () => {
    expect(toHistoryEntry(42)).toEqual([]);
    expect(toHistoryEntry({ connId: "c1" })).toEqual([]);
    expect(toHistoryEntry({ sql: "x", connId: 5 })).toEqual([{ sql: "x" }]);
  });
});
