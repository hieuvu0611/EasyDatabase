import { describe, it, expect, beforeEach } from "vitest";
import {
  getFilterHistory,
  saveFilterToHistory,
  removeFilterFromHistory,
  clearFilterHistoryStorage,
} from "./filterHistoryStore";

describe("filterHistoryStore", () => {
  const connId = "conn-123";
  const table = "users";

  beforeEach(() => {
    localStorage.clear();
  });

  it("returns empty array when no history exists", () => {
    expect(getFilterHistory(connId, table)).toEqual([]);
  });

  it("saves filters, deduplicates and keeps newest first", () => {
    saveFilterToHistory(connId, table, "id = 1");
    saveFilterToHistory(connId, table, "status = 'active'");
    expect(getFilterHistory(connId, table)).toEqual(["status = 'active'", "id = 1"]);

    // Saving existing moves it to top
    saveFilterToHistory(connId, table, "id = 1");
    expect(getFilterHistory(connId, table)).toEqual(["id = 1", "status = 'active'"]);
  });

  it("caps history at 20 items", () => {
    for (let i = 1; i <= 25; i++) {
      saveFilterToHistory(connId, table, `col = ${i}`);
    }
    const history = getFilterHistory(connId, table);
    expect(history.length).toBe(20);
    expect(history[0]).toBe("col = 25");
  });

  it("removes a specific filter item", () => {
    saveFilterToHistory(connId, table, "item 1");
    saveFilterToHistory(connId, table, "item 2");
    removeFilterFromHistory(connId, table, "item 1");
    expect(getFilterHistory(connId, table)).toEqual(["item 2"]);
  });

  it("clears all history for the table", () => {
    saveFilterToHistory(connId, table, "filter A");
    saveFilterToHistory(connId, table, "filter B");
    clearFilterHistoryStorage(connId, table);
    expect(getFilterHistory(connId, table)).toEqual([]);
  });
});
