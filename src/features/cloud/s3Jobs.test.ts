import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/api/path", () => ({ join: vi.fn(async (...parts: string[]) => parts.join("/")) }));
vi.mock("../explorer/schemaApi", () => ({ switchMongoDb: vi.fn(() => Promise.resolve()) }));
const backup = vi.hoisted(() => ({ startDatabaseBackup: vi.fn(), startDatabaseRestore: vi.fn() }));
const s3 = vi.hoisted(() => ({
  newS3StagingPath: vi.fn(),
  startS3Upload: vi.fn(),
  startS3Download: vi.fn(),
  discardStagingFile: vi.fn(() => Promise.resolve()),
}));
vi.mock("../explorer/backupApi", () => backup);
vi.mock("./s3Api", () => s3);

import { startS3Backup, startS3Restore } from "./s3Jobs";
import { useBackupStore } from "../../stores/backupStore";

const target = { connId: "c1", namespace: "public", engine: "postgres" };
const complete = (id: string) => useBackupStore.getState().updateJob(id, "completed");

describe("s3Jobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBackupStore.setState({ jobs: [] });
  });

  it("backs up to staging, then uploads and returns the object key", async () => {
    s3.newS3StagingPath.mockResolvedValue("/cache/s3-staging/u_a.sql");
    backup.startDatabaseBackup.mockResolvedValue("b1");
    s3.startS3Upload.mockResolvedValue(["u1", "p/public/a.sql"]);

    const run = startS3Backup(target, "a.sql");
    await vi.waitFor(() => expect(backup.startDatabaseBackup).toHaveBeenCalledWith("c1", "/cache/s3-staging/u_a.sql", "public"));
    complete("b1");
    await vi.waitFor(() => expect(s3.startS3Upload).toHaveBeenCalledWith("/cache/s3-staging/u_a.sql", "public", "a.sql"));
    complete("u1");

    expect(await run).toEqual({ key: "p/public/a.sql", stagingPath: "/cache/s3-staging/u_a.sql" });
  });

  it("continues when backup and upload finish before their IDs are returned", async () => {
    s3.newS3StagingPath.mockResolvedValue("/cache/s3-staging/u_a.sql");
    backup.startDatabaseBackup.mockImplementation(async () => {
      complete("early-backup");
      return "early-backup";
    });
    s3.startS3Upload.mockImplementation(async () => {
      complete("early-upload");
      return ["early-upload", "p/public/a.sql"];
    });

    await expect(startS3Backup(target, "a.sql")).resolves.toEqual({
      key: "p/public/a.sql", stagingPath: "/cache/s3-staging/u_a.sql",
    });
  });

  it("returns null and never uploads when the backup job fails", async () => {
    s3.newS3StagingPath.mockResolvedValue("/cache/s3-staging/u_a.sql");
    backup.startDatabaseBackup.mockResolvedValue("b1");

    const run = startS3Backup(target, "a.sql");
    await vi.waitFor(() => expect(backup.startDatabaseBackup).toHaveBeenCalled());
    useBackupStore.getState().updateJob("b1", "failed", "boom");

    expect(await run).toBeNull();
    expect(s3.startS3Upload).not.toHaveBeenCalled();
  });

  it("distinguishes a cancelled backup from an upload failure", async () => {
    s3.newS3StagingPath.mockResolvedValue("/cache/s3-staging/u_a.sql");
    backup.startDatabaseBackup.mockResolvedValue("b1");

    const run = startS3Backup(target, "a.sql");
    await vi.waitFor(() => expect(useBackupStore.getState().jobs.some((job) => job.id === "b1")).toBe(true));
    useBackupStore.getState().updateJob("b1", "cancelled");

    expect(await run).toEqual({ status: "cancelled" });
    expect(s3.startS3Upload).not.toHaveBeenCalled();
  });

  it("preserves cancellation of the upload phase", async () => {
    s3.newS3StagingPath.mockResolvedValue("/cache/s3-staging/u_a.sql");
    backup.startDatabaseBackup.mockResolvedValue("b1");
    s3.startS3Upload.mockResolvedValue(["u1", "p/public/a.sql"]);
    const run = startS3Backup(target, "a.sql");
    await vi.waitFor(() => expect(useBackupStore.getState().jobs.some((job) => job.id === "b1")).toBe(true));
    complete("b1");
    await vi.waitFor(() => expect(useBackupStore.getState().jobs.some((job) => job.id === "u1")).toBe(true));
    useBackupStore.getState().updateJob("u1", "cancelled");
    await expect(run).resolves.toEqual({ status: "cancelled" });
  });

  it("downloads, restores, then discards the staging file", async () => {
    s3.startS3Download.mockResolvedValue(["d1", "/cache/s3-staging/x_a.sql"]);
    backup.startDatabaseRestore.mockResolvedValue("r1");

    const run = startS3Restore(target, "p/public/a.sql");
    await vi.waitFor(() => expect(s3.startS3Download).toHaveBeenCalledWith("p/public/a.sql", undefined));
    complete("d1");
    await vi.waitFor(() =>
      expect(backup.startDatabaseRestore).toHaveBeenCalledWith("c1", "/cache/s3-staging/x_a.sql", "public", undefined),
    );
    complete("r1");

    expect(await run).toBe(true);
    expect(s3.discardStagingFile).toHaveBeenCalledWith("/cache/s3-staging/x_a.sql");
  });

  it.each(["failed", "cancelled"] as const)("does not discard a staging path after a %s download", async (status) => {
    s3.startS3Download.mockResolvedValue(["d1", "/cache/s3-staging/x_a.sql"]);

    const run = startS3Restore(target, "p/public/a.sql");
    await vi.waitFor(() => expect(s3.startS3Download).toHaveBeenCalled());
    useBackupStore.getState().updateJob("d1", status, "denied");

    expect(await run).toBe(false);
    expect(backup.startDatabaseRestore).not.toHaveBeenCalled();
    expect(s3.discardStagingFile).not.toHaveBeenCalled();
  });
});
