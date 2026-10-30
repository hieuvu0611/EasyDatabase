import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ToastProvider } from "../../shared/ui/Toast";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { registerUnsavedWork } from "./unsavedWork";
import { WorkspaceTabBar } from "./WorkspaceTabBar";

describe("workspace tab close", () => {
  beforeEach(() => useWorkspaceStore.setState({
    openObjects: [
      { id: "dirty", connId: "c", table: "a", label: "Dirty table", engine: "postgres" },
      { id: "clean", connId: "c", table: "b", label: "Clean table", engine: "postgres" },
    ],
    activeObjectId: "dirty",
  }));
  afterEach(() => useWorkspaceStore.setState({ openObjects: [], activeObjectId: null }));

  it("protects dirty tabs and honors cancel or explicit discard", () => {
    const unregister = registerUnsavedWork("dirty", () => true);
    const view = render(<ToastProvider><WorkspaceTabBar /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: /close dirty table/i }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useWorkspaceStore.getState().openObjects).toHaveLength(2);
    fireEvent(screen.getByRole("tab", { name: /dirty table/i }), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    fireEvent.click(screen.getByRole("button", { name: "Close anyway" }));
    expect(useWorkspaceStore.getState().openObjects.map((o) => o.id)).toEqual(["clean"]);
    view.unmount();
    unregister();
  });
});
