import { describe, expect, it } from "vitest";
import { act, render } from "@testing-library/react";
import { DataGridStoreProvider, useDataGridStore } from "../object-view/dataGridStore";
import { hasUnsavedWork, registerUnsavedWork } from "./unsavedWork";

describe("unsaved workspace work", () => {
  it("detects staged changes in each table's own grid store and unregisters on close", () => {
    let grid: ReturnType<typeof useDataGridStore.getState>;
    function Capture() {
      grid = useDataGridStore();
      return null;
    }
    const view = render(<DataGridStoreProvider objectId="table-a"><Capture /></DataGridStoreProvider>);
    expect(hasUnsavedWork(["table-a"])).toBe(false);
    act(() => grid.addStagedRow(["name"]));
    expect(hasUnsavedWork(["table-a"])).toBe(true);
    expect(hasUnsavedWork(["table-b"])).toBe(false);
    act(() => grid.clearStagedInsertions());
    expect(hasUnsavedWork(["table-a"])).toBe(false);
    act(() => grid.updateDirtyValue(0, "name", "old", "new"));
    expect(hasUnsavedWork(["table-a"])).toBe(true);
    view.unmount();
    expect(hasUnsavedWork(["table-a"])).toBe(false);
  });

  it("does not unregister a newer check for the same object", () => {
    const cleanupOld = registerUnsavedWork("same", () => false);
    const cleanupNew = registerUnsavedWork("same", () => true);
    cleanupOld();
    expect(hasUnsavedWork(["same"])).toBe(true);
    cleanupNew();
  });
});
