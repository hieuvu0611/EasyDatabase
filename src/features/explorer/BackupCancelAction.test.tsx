// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../shared/ui/Toast";
import type { BackupJob } from "../../stores/backupStore";
import { BackupCancelAction } from "./BackupCancelAction";

const cancel = vi.hoisted(() => vi.fn());
const cancelRestore = vi.hoisted(() => vi.fn());
const cancelTransfer = vi.hoisted(() => vi.fn());
vi.mock("./backupApi", () => ({ cancelDatabaseBackup: cancel, cancelDatabaseRestore: cancelRestore }));
vi.mock("../cloud/s3Api", () => ({ cancelS3Transfer: cancelTransfer }));

const job: BackupJob = { id: "job-1", connId: "conn", type: "backup", outputPath: "/tmp/test", status: "running", startTime: 0 };

describe("BackupCancelAction", () => {
  beforeEach(() => { cancel.mockReset(); cancelRestore.mockReset(); cancelTransfer.mockReset(); });

  it.each(["upload", "download"] as const)("cancels an S3 %s", async (type) => {
    cancelTransfer.mockResolvedValue(undefined);
    render(<ToastProvider><BackupCancelAction job={{ ...job, type }} /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Cancel transfer" }));
    await waitFor(() => expect(cancelTransfer).toHaveBeenCalledWith("job-1"));
    expect(screen.getByText(/Waiting for the current transfer operation/)).toBeInTheDocument();
  });

  it("sends restore cancellation through the restore command", async () => {
    cancelRestore.mockResolvedValue(undefined);
    render(<ToastProvider><BackupCancelAction job={{ ...job, type: "restore" }} /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Cancel restore" }));
    await waitFor(() => expect(cancelRestore).toHaveBeenCalledWith("job-1"));
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.getByText(/Parsing or the current database operation/)).toBeInTheDocument();
    expect(screen.getByText(/Stopping may leave changes/)).toBeInTheDocument();
  });

  it("requests cancellation and explains that the current operation may take time", async () => {
    cancel.mockResolvedValue(undefined);
    const { rerender } = render(<ToastProvider><BackupCancelAction job={job} /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Cancel backup" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("job-1"));
    expect(screen.getByText(/Waiting for the current database operation/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel backup" })).toBeDisabled();
    rerender(<ToastProvider><BackupCancelAction job={{ ...job, status: "cancelled" }} /></ToastProvider>);
    expect(screen.queryByRole("button", { name: "Cancel backup" })).not.toBeInTheDocument();
  });

  it("shows an error and permits retry when cancellation is rejected", async () => {
    cancel.mockRejectedValue("already publishing");
    render(<ToastProvider><BackupCancelAction job={job} /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Cancel backup" }));
    expect(await screen.findByText(/Failed to cancel backup: already publishing/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel backup" })).toBeEnabled();
  });
});
