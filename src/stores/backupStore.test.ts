import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

import { capFinishedJobs, MAX_FINISHED_JOBS, useBackupStore, type BackupJob } from "./backupStore";
import { whenJobStatus } from "../features/checkpoint/checkpointJobs";

const makeJob = (id: string, status: BackupJob["status"]): BackupJob => ({
  id,
  connId: "c1",
  outputPath: `/tmp/${id}`,
  status,
  startTime: 0,
});

describe("capFinishedJobs", () => {
  it("keeps every running job and only the newest finished ones", () => {
    const jobs = [
      makeJob("run-1", "running"),
      ...Array.from({ length: MAX_FINISHED_JOBS + 5 }, (_, i) => makeJob(`done-${i}`, "completed")),
      makeJob("run-2", "running"),
    ];

    const capped = capFinishedJobs(jobs);

    expect(capped.filter((j) => j.status === "running").map((j) => j.id)).toEqual(["run-1", "run-2"]);
    expect(capped.filter((j) => j.status !== "running")).toHaveLength(MAX_FINISHED_JOBS);
    expect(capped.some((j) => j.id === "done-0")).toBe(true);
    expect(capped.some((j) => j.id === `done-${MAX_FINISHED_JOBS}`)).toBe(false);
  });

  it("returns jobs unchanged when under the cap", () => {
    const jobs = [makeJob("a", "failed"), makeJob("b", "running")];
    expect(capFinishedJobs(jobs)).toEqual(jobs);
  });
});

describe("useBackupStore", () => {
  beforeEach(() => {
    useBackupStore.setState({ jobs: [], pendingEvents: {} });
  });

  it("trims the oldest finished job when adding beyond the cap", () => {
    for (let i = 0; i < MAX_FINISHED_JOBS + 1; i++) {
      useBackupStore.getState().addJob(makeJob(`j-${i}`, "completed"));
    }

    const { jobs } = useBackupStore.getState();
    expect(jobs).toHaveLength(MAX_FINISHED_JOBS);
    expect(jobs[0].id).toBe(`j-${MAX_FINISHED_JOBS}`);
    expect(jobs.some((j) => j.id === "j-0")).toBe(false);
  });

  it("applies an early terminal event when the job is registered", () => {
    const store = useBackupStore.getState();
    store.updateJob("early", "running", undefined, 40);
    store.updateJob("early", "failed", "disk full", 40);
    store.updateJob("early", "running", undefined, 80);
    store.addJob(makeJob("early", "running"));

    expect(useBackupStore.getState().jobs[0]).toMatchObject({
      status: "failed", error: "disk full", progress: 40,
    });
    expect(useBackupStore.getState().pendingEvents).toEqual({});
  });

  it("does not replace a finished status with late progress", () => {
    const store = useBackupStore.getState();
    store.addJob(makeJob("done", "running"));
    store.updateJob("done", "cancelled");
    store.updateJob("done", "running", undefined, 90);
    expect(useBackupStore.getState().jobs[0].status).toBe("cancelled");
  });

  it("retains the terminal status of an old running job so its workflow can continue", async () => {
    const store = useBackupStore.getState();
    store.addJob(makeJob("long-running", "running"));
    const outcome = whenJobStatus("long-running");
    for (let i = 0; i < MAX_FINISHED_JOBS; i++) {
      store.addJob(makeJob(`newer-${i}`, "completed"));
    }
    store.updateJob("long-running", "cancelled");

    expect(useBackupStore.getState().jobs.find((job) => job.id === "long-running")?.status).toBe("cancelled");
    await expect(outcome).resolves.toBe("cancelled");
  });
});
