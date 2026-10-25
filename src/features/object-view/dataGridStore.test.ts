import { describe, it, expect } from "vitest";
import { createDataGridStore } from "./dataGridStore";

describe("dataGridStore - filterHistory", () => {
  it("initializes with empty filter history", () => {
    const store = createDataGridStore();
    expect(store.getState().filterHistory).toEqual([]);
  });

  it("adds unique non-empty filters to history", () => {
    const store = createDataGridStore();
    
    store.getState().addFilterToHistory("status = 'active'");
    expect(store.getState().filterHistory).toEqual(["status = 'active'"]);

    // Should ignore empty/whitespace-only filters
    store.getState().addFilterToHistory("   ");
    expect(store.getState().filterHistory).toEqual(["status = 'active'"]);

    store.getState().addFilterToHistory("age > 18");
    expect(store.getState().filterHistory).toEqual(["age > 18", "status = 'active'"]);
  });

  it("moves existing filter to the front of history if added again", () => {
    const store = createDataGridStore();
    
    store.getState().addFilterToHistory("A");
    store.getState().addFilterToHistory("B");
    store.getState().addFilterToHistory("C");
    expect(store.getState().filterHistory).toEqual(["C", "B", "A"]);

    // Add A again - should move A to the front
    store.getState().addFilterToHistory("A");
    expect(store.getState().filterHistory).toEqual(["A", "C", "B"]);

    // Add B again - should move B to the front
    store.getState().addFilterToHistory("B");
    expect(store.getState().filterHistory).toEqual(["B", "A", "C"]);
  });

  it("caps the filter history at 5 items", () => {
    const store = createDataGridStore();
    
    store.getState().addFilterToHistory("1");
    store.getState().addFilterToHistory("2");
    store.getState().addFilterToHistory("3");
    store.getState().addFilterToHistory("4");
    store.getState().addFilterToHistory("5");
    expect(store.getState().filterHistory).toEqual(["5", "4", "3", "2", "1"]);

    // Add 6th item - 1 should be dropped
    store.getState().addFilterToHistory("6");
    expect(store.getState().filterHistory).toEqual(["6", "5", "4", "3", "2"]);

    // Add 7th item - 2 should be dropped
    store.getState().addFilterToHistory("7");
    expect(store.getState().filterHistory).toEqual(["7", "6", "5", "4", "3"]);
  });

  it("clears the filter history", () => {
    const store = createDataGridStore();
    
    store.getState().addFilterToHistory("A");
    store.getState().addFilterToHistory("B");
    expect(store.getState().filterHistory).toEqual(["B", "A"]);

    store.getState().clearFilterHistory();
    expect(store.getState().filterHistory).toEqual([]);
  });
});

describe("dataGridStore - columnWidths", () => {
  it("initializes with empty column widths", () => {
    const store = createDataGridStore();
    expect(store.getState().columnWidths.size).toBe(0);
  });

  it("sets and clamps column width within bounds (60px to 1200px)", () => {
    const store = createDataGridStore();
    
    // Normal width
    store.getState().setColumnWidth("obj-1", "name", 250);
    expect(store.getState().columnWidths.get("obj-1")?.get("name")).toBe(250);

    // Below minimum (60px)
    store.getState().setColumnWidth("obj-1", "id", 30);
    expect(store.getState().columnWidths.get("obj-1")?.get("id")).toBe(60);

    // Above maximum (1200px)
    store.getState().setColumnWidth("obj-1", "bio", 2000);
    expect(store.getState().columnWidths.get("obj-1")?.get("bio")).toBe(1200);
  });
});

describe("dataGridStore - hiddenColumns batch actions", () => {
  it("sets hidden columns directly", () => {
    const store = createDataGridStore();
    store.getState().setHiddenColumns("obj-1", new Set(["email", "created_at"]));
    expect(store.getState().hiddenColumns.get("obj-1")).toEqual(new Set(["email", "created_at"]));
    expect(store.getState().isColumnHidden("obj-1", "email")).toBe(true);
    expect(store.getState().isColumnHidden("obj-1", "id")).toBe(false);
  });

  it("shows all columns", () => {
    const store = createDataGridStore();
    store.getState().setHiddenColumns("obj-1", new Set(["email", "created_at"]));
    store.getState().showAllColumns("obj-1");
    expect(store.getState().hiddenColumns.get("obj-1")?.size).toBe(0);
    expect(store.getState().isColumnHidden("obj-1", "email")).toBe(false);
  });

  it("hides all columns while keeping specified or primary column", () => {
    const store = createDataGridStore();
    const allCols = ["id", "username", "email", "created_at"];
    store.getState().hideAllColumns("obj-1", allCols, ["id"]);
    expect(store.getState().isColumnHidden("obj-1", "id")).toBe(false);
    expect(store.getState().isColumnHidden("obj-1", "username")).toBe(true);
    expect(store.getState().isColumnHidden("obj-1", "email")).toBe(true);
    expect(store.getState().isColumnHidden("obj-1", "created_at")).toBe(true);
  });
});
