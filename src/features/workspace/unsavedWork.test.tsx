import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DataGridStoreProvider, useDataGridStore } from "../object-view/dataGridStore";
import { hasUnsavedWork, registerUnsavedWork } from "./unsavedWork";
import { CellExpandModal } from "../../shared/ui/CellExpandModal";
import { EditDocumentModal, InsertDocumentForm } from "../object-view/DocumentDialogs";
import { vi } from "vitest";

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

  it("tracks invalid and valid JSON cell drafts alongside the grid check", () => {
    const view = render(<DataGridStoreProvider objectId="cell"><CellExpandModal objectId="cell" column="data" value={{ a: 1 }} onClose={vi.fn()} onSave={vi.fn()} /></DataGridStoreProvider>);
    expect(hasUnsavedWork(["cell"])).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: /raw/i }));
    fireEvent.change(screen.getByLabelText(/raw/i), { target: { value: "{" } });
    expect(hasUnsavedWork(["cell"])).toBe(true);
    fireEvent.change(screen.getByLabelText(/raw/i), { target: { value: '{"a":2}' } });
    expect(hasUnsavedWork(["cell"])).toBe(true);
    view.unmount();
    expect(hasUnsavedWork(["cell"])).toBe(false);
  });

  it("tracks a document insertion draft until the form closes", () => {
    const view = render(<InsertDocumentForm objectId="document" onInsert={vi.fn()} onCancel={vi.fn()} />);
    expect(hasUnsavedWork(["document"])).toBe(false);
    fireEvent.change(screen.getByLabelText(/new document/i), { target: { value: '{"name":"draft"}' } });
    expect(hasUnsavedWork(["document"])).toBe(true);
    view.unmount();
    expect(hasUnsavedWork(["document"])).toBe(false);
  });

  it("tracks document edits, restored text, and cleanup", () => {
    const view = render(<EditDocumentModal objectId="document" doc={{ name: "original" }} onSave={vi.fn()} onCancel={vi.fn()} />);
    const editor = screen.getByRole("textbox", { name: /edit document/i });
    const original = (editor as HTMLTextAreaElement).value;
    expect(hasUnsavedWork(["document"])).toBe(false);
    fireEvent.change(editor, { target: { value: '{"name":"changed"}' } });
    expect(hasUnsavedWork(["document"])).toBe(true);
    fireEvent.change(editor, { target: { value: original } });
    expect(hasUnsavedWork(["document"])).toBe(false);
    fireEvent.change(editor, { target: { value: "{" } });
    expect(hasUnsavedWork(["document"])).toBe(true);
    view.unmount();
    expect(hasUnsavedWork(["document"])).toBe(false);
  });
});
