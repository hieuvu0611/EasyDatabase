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
  pendingEvents: Record<string, Partial<BackupJob>>;
  jobsDrawerOpenCount: number;
  jobsDrawerOpen: boolean;
  setJobsDrawerOpen: (open: boolean) => void;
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
const MAX_PENDING_EVENTS = 256;

/** Keep running jobs and up to `max` finished jobs, including a newly finished job if supplied. */
export function capFinishedJobs(jobs: BackupJob[], max: number = MAX_FINISHED_JOBS, retainId?: string): BackupJob[] {
  const finished = jobs.filter((j) => j.status !== "running");
  const retained = retainId && max > 0 ? finished.find((j) => j.id === retainId) : undefined;
  const finishedIds = new Set(
    finished.filter((j) => j.id !== retained?.id).slice(0, max - (retained ? 1 : 0)).map((j) => j.id)
  );
  if (retained) finishedIds.add(retained.id);
  return jobs.filter((j) => j.status === "running" || finishedIds.has(j.id));
}

export const useBackupStore = create<BackupState>((set) => ({
  jobs: [],
  pendingEvents: {},
  jobsDrawerOpenCount: 0,
  jobsDrawerOpen: false,
  setJobsDrawerOpen: (open) => set((state) => {
    const count = Math.max(0, (open ? state.jobsDrawerOpenCount + 1 : state.jobsDrawerOpenCount - 1));
    return { jobsDrawerOpenCount: count, jobsDrawerOpen: count > 0 };
  }),
  addJob: (job) => set((state) => {
    const { [job.id]: pending, ...remaining } = state.pendingEvents;
    return {
      jobs: capFinishedJobs([{ ...job, ...pending }, ...state.jobs]),
      pendingEvents: remaining,
    };
  }),
  updateJob: (id, status, error, progress, current, total, jobType, extra) =>
    set((state) => {
      const update = {
        status,
        error,
        ...(progress !== undefined ? { progress } : {}),
        ...(current !== undefined ? { current } : {}),
        ...(total !== undefined ? { total } : {}),
        ...(jobType ? { type: jobType } : {}),
        ...(extra?.rows !== undefined ? { rows: extra.rows } : {}),
        ...(extra?.table !== undefined ? { table: extra.table } : {}),
        ...(extra?.droppedFields !== undefined ? { droppedFields: extra.droppedFields } : {}),
      };
      if (!state.jobs.some((job) => job.id === id)) {
        const previous = state.pendingEvents[id];
        if (previous?.status && previous.status !== "running") return state;
        const entries = Object.entries({ ...state.pendingEvents, [id]: { ...previous, ...update } });
        return { pendingEvents: Object.fromEntries(entries.slice(-MAX_PENDING_EVENTS)) };
      }
      return {
        jobs: capFinishedJobs(
          state.jobs.map((job) =>
            job.id === id && job.status === "running" ? { ...job, ...update } : job
          ), MAX_FINISHED_JOBS, status !== "running" && state.jobs.some((job) => job.id === id && job.status === "running") ? id : undefined
        ),
      };
    }),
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
});
void unlistenBackupStatus.catch((error) => {
  console.error("Failed to listen to backup-status events:", error);
});

/** Register the listener before starting a job that may finish immediately. */
export async function waitForBackupStatusListener(): Promise<void> {
  await unlistenBackupStatus;
}

// Vite HMR re-executes this module; drop the old listener so events aren't handled twice.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    void unlistenBackupStatus.then((unlisten) => unlisten()).catch((error) => {
      console.error("Failed to listen to backup-status events:", error);
    });
  });
}
