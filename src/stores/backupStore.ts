import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";

export type JobType = "backup" | "restore" | "export" | "upload" | "download";
export type JobStatus = "running" | "completed" | "failed" | "cancelled";

/** Export-only progress details (rows written, current table, CSV fields skipped). */
export interface JobExtra {
  rows?: number;
  table?: string;
  droppedFields?: number;
}

export interface BackupJob extends JobExtra {
  id: string;
  type?: JobType;
  connId: string;
  dbName?: string;
  filePath?: string;
  outputPath: string;
  status: JobStatus;
  progress?: number;
  current?: number;
  total?: number;
  error?: string;
  startTime: number;
}

interface BackupState {
  jobs: BackupJob[];
  addJob: (job: BackupJob) => void;
  updateJob: (
    id: string,
    status: JobStatus,
    error?: string,
    progress?: number,
    current?: number,
    total?: number,
    jobType?: JobType,
    extra?: JobExtra
  ) => void;
  clearHistory: () => void;
}

/** Finished (non-running) jobs kept in memory; older ones are dropped. */
export const MAX_FINISHED_JOBS = 50;

/** Keep all running jobs plus the newest `max` finished ones (jobs are newest-first). */
export function capFinishedJobs(jobs: BackupJob[], max: number = MAX_FINISHED_JOBS): BackupJob[] {
  const finishedIds = new Set(
    jobs.filter((j) => j.status !== "running").slice(0, max).map((j) => j.id)
  );
  return jobs.filter((j) => j.status === "running" || finishedIds.has(j.id));
}

export const useBackupStore = create<BackupState>((set) => ({
  jobs: [],
  addJob: (job) => set((state) => ({ jobs: capFinishedJobs([job, ...state.jobs]) })),
  updateJob: (id, status, error, progress, current, total, jobType, extra) =>
    set((state) => ({
      jobs: capFinishedJobs(
        state.jobs.map((job) =>
          job.id === id
            ? {
                ...job,
                status,
                error,
                ...(progress !== undefined ? { progress } : {}),
                ...(current !== undefined ? { current } : {}),
                ...(total !== undefined ? { total } : {}),
                ...(jobType ? { type: jobType } : {}),
                ...(extra?.rows !== undefined ? { rows: extra.rows } : {}),
                ...(extra?.table !== undefined ? { table: extra.table } : {}),
                ...(extra?.droppedFields !== undefined ? { droppedFields: extra.droppedFields } : {}),
              }
            : job
        )
      ),
    })),
  clearHistory: () => set((state) => ({ jobs: state.jobs.filter((j) => j.status === "running") })),
}));

interface BackupStatusEvent {
  id: string;
  job_type?: JobType;
  status: JobStatus;
  progress?: number;
  current?: number;
  total?: number;
  rows?: number;
  table?: string;
  dropped_fields?: number;
  error?: string;
}

// Automatically listen to backend events to update jobs status
const unlistenBackupStatus = listen<BackupStatusEvent>("backup-status", (event) => {
  const { id, status, error, progress, current, total, job_type, rows, table, dropped_fields } = event.payload;
  useBackupStore
    .getState()
    .updateJob(id, status, error, progress, current, total, job_type, { rows, table, droppedFields: dropped_fields });
}).catch((e) => {
  console.error("Failed to listen to backup-status events:", e);
  return undefined;
});

// Vite HMR re-executes this module; drop the old listener so events aren't handled twice.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    void unlistenBackupStatus.then((unlisten) => unlisten?.());
  });
}
