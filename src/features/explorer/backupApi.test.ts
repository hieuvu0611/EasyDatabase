import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  ready: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../stores/backupStore", () => ({ waitForBackupStatusListener: mocks.ready }));

import { cancelDatabaseBackup, cancelDatabaseRestore, startDatabaseBackup, startDatabaseRestore } from "./backupApi";

describe("backup job listener", () => {
  it("waits for the status listener before starting a backup", async () => {
    let ready!: () => void;
    mocks.ready.mockReturnValueOnce(new Promise<void>((resolve) => { ready = resolve; }));
    mocks.invoke.mockResolvedValueOnce("job-1");
    const result = startDatabaseBackup("c1", "/tmp/backup.sql", "public");
    expect(mocks.invoke).not.toHaveBeenCalled();
    ready();
    await expect(result).resolves.toBe("job-1");
    expect(mocks.invoke).toHaveBeenCalledWith("start_database_backup", {
      connId: "c1", outputPath: "/tmp/backup.sql", dbName: "public",
    });
  });

  it("does not start a restore when the listener fails", async () => {
    mocks.invoke.mockClear();
    mocks.ready.mockRejectedValueOnce(new Error("listener unavailable"));
    await expect(startDatabaseRestore("c1", "/tmp/backup.sql")).rejects.toThrow("listener unavailable");
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("sends the backup job ID to the cancellation command", async () => {
    mocks.invoke.mockClear();
    mocks.invoke.mockResolvedValueOnce(undefined);
    await cancelDatabaseBackup("job-1");
    expect(mocks.invoke).toHaveBeenCalledWith("cancel_database_backup", { jobId: "job-1" });
  });

  it("sends the restore job ID to the cancellation command", async () => {
    mocks.invoke.mockClear();
    mocks.invoke.mockResolvedValueOnce(undefined);
    await cancelDatabaseRestore("restore-1");
    expect(mocks.invoke).toHaveBeenCalledWith("cancel_database_restore", { jobId: "restore-1" });
  });
});
