import type { TranslationKey } from "../../lib/i18n/mapping";
import type { BackupJob, JobStatus, JobType } from "../../stores/backupStore";

export const JOB_TYPE_LABEL: Record<JobType, TranslationKey> = {
  backup: "backupJobType",
  restore: "restoreJobType",
  export: "exportJobType",
  upload: "uploadJobType",
  download: "downloadJobType",
};

/** Caption for a job that targets the connection's current database, not a named one. */
export const JOB_SCOPE_CONN_LABEL: Record<JobType, TranslationKey> = {
  backup: "backupTitleConn",
  restore: "restoreTitleConn",
  export: "exportScopeConn",
  upload: "backupTitleConn",
  download: "restoreTitleConn",
};

const JOB_TITLE: Record<JobType, Record<JobStatus, TranslationKey>> = {
  backup: { running: "backingUpDatabase", completed: "backupCompleted", failed: "backupFailed", cancelled: "backupCancelled" },
  restore: { running: "restoringBackup", completed: "restoreCompleted", failed: "restoreFailed", cancelled: "restoreCancelled" },
  export: { running: "exportingData", completed: "exportCompleted", failed: "exportJobFailed", cancelled: "exportCancelled" },
  upload: { running: "jobUpload", completed: "s3UploadDone", failed: "s3UploadFailed", cancelled: "transferCancelled" },
  download: { running: "jobDownload", completed: "s3DownloadDone", failed: "s3DownloadFailed", cancelled: "transferCancelled" },
};

export const jobType = (job: BackupJob): JobType => job.type ?? "backup";

export const jobTitleKey = (job: BackupJob): TranslationKey => JOB_TITLE[jobType(job)][job.status];

export const jobWarningKey = (job: BackupJob): TranslationKey | undefined => {
  if (job.status !== "cancelled") return undefined;
  if (jobType(job) === "restore") return "restoreCancelledWarning";
  if (jobType(job) === "upload") return "transferUploadCancelledWarning";
  return undefined;
};

/** Percent bars only mean something when the job reports real progress steps. */
export const hasPercentProgress = (job: BackupJob): job is BackupJob & { progress: number } =>
  job.progress !== undefined && (job.type !== "export" || (job.total ?? 0) > 1);
