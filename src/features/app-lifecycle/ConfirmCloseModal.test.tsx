import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const apiMock = vi.hoisted(() => ({
  exitApp: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("./appLifecycleApi", () => apiMock);

import { ConfirmCloseModal } from "./ConfirmCloseModal";
import { useBackupStore } from "../../stores/backupStore";
import { useConnectionStore } from "../connection/connectionStore";
import type { ConnectionMeta } from "../../shared/types";
import { registerUnsavedWork } from "../workspace/unsavedWork";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { CellExpandModal } from "../../shared/ui/CellExpandModal";
import { EditDocumentModal } from "../object-view/DocumentDialogs";

describe("ConfirmCloseModal", () => {
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useBackupStore.setState({ jobs: [] });
    useConnectionStore.setState({ activeConnections: [] });
  });

  it("renders modal with title and cancel/confirm buttons", () => {
    render(<ConfirmCloseModal onClose={onClose} />);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Quit Application" })).toBeInTheDocument();
  });

  it("warns about unsaved work when quitting", () => {
    useWorkspaceStore.setState({ openObjects: [{ id: "dirty", connId: "c", table: "t", label: "t", engine: "postgres" }] });
    const cleanup = registerUnsavedWork("dirty", () => true);
    const view = render(<ConfirmCloseModal onClose={onClose} />);
    expect(screen.getByTestId("confirm-close-unsaved-warning")).toBeInTheDocument();
    view.unmount();
    cleanup();
    useWorkspaceStore.setState({ openObjects: [] });
  });

  it("warns when a JSON cell editor has an unsaved draft", () => {
    useWorkspaceStore.setState({ openObjects: [{ id: "draft", connId: "c", table: "t", label: "t", engine: "postgres" }] });
    const editor = render(<CellExpandModal objectId="draft" column="data" value={{ a: 1 }} onClose={vi.fn()} onSave={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /raw/i }));
    fireEvent.change(screen.getByLabelText(/raw/i), { target: { value: "{" } });
    const dialog = render(<ConfirmCloseModal onClose={onClose} />);
    expect(screen.getByTestId("confirm-close-unsaved-warning")).toBeInTheDocument();
    dialog.unmount();
    editor.unmount();
    useWorkspaceStore.setState({ openObjects: [] });
  });

  it("warns when an existing document has an invalid unsaved edit", () => {
    useWorkspaceStore.setState({ openObjects: [{ id: "document", connId: "c", table: "t", label: "t", engine: "mongo" }] });
    const editor = render(<EditDocumentModal objectId="document" doc={{ name: "original" }} onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: /edit document/i }), { target: { value: "{" } });
    const dialog = render(<ConfirmCloseModal onClose={onClose} />);
    expect(screen.getByTestId("confirm-close-unsaved-warning")).toBeInTheDocument();
    dialog.unmount();
    editor.unmount();
    useWorkspaceStore.setState({ openObjects: [] });
  });

  it("calls onClose when Cancel button is clicked", () => {
    render(<ConfirmCloseModal onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("moves default focus to Cancel", () => {
    render(<ConfirmCloseModal onClose={onClose} />);

    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("calls onClose when Escape key is pressed", () => {
    render(<ConfirmCloseModal onClose={onClose} />);

    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls exitApp when Confirm button is clicked", async () => {
    render(<ConfirmCloseModal onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Quit Application" }));

    await waitFor(() => {
      expect(apiMock.exitApp).toHaveBeenCalledTimes(1);
    });
  });

  it("does not quit when Enter is pressed on the default Cancel button", () => {
    render(<ConfirmCloseModal onClose={onClose} />);

    fireEvent.keyDown(window, { key: "Enter" });
    expect(apiMock.exitApp).not.toHaveBeenCalled();
  });

  it("displays running jobs warning if there are active backup/export jobs", () => {
    useBackupStore.setState({
      jobs: [
        {
          id: "job-1",
          connId: "c1",
          outputPath: "/tmp/out.sql",
          status: "running",
          startTime: Date.now(),
        },
      ],
    });

    render(<ConfirmCloseModal onClose={onClose} />);

    expect(screen.getByTestId("confirm-close-running-jobs-warning")).toBeInTheDocument();
  });

  it("displays active connections info if active connections exist", () => {
    useConnectionStore.setState({
      activeConnections: [
        { id: "c1", name: "Production DB", db_type: "postgres" } as ConnectionMeta,
      ],
    });

    render(<ConfirmCloseModal onClose={onClose} />);

    expect(screen.getByTestId("confirm-close-active-connections-info")).toBeInTheDocument();
  });
});
