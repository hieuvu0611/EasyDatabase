import { startDatabaseBackup, startDatabaseRestore } from "../explorer/backupApi";
import { switchIfNeeded, track, whenJobDone, whenJobStatus } from "../checkpoint/checkpointJobs";
import { discardStagingFile, newS3StagingPath, startS3Download, startS3Upload } from "./s3Api";

interface Target {
  connId: string;
  namespace: string;
  engine: string;
}

/** Dump to a staging file, then upload it; retain cancellation separately from failure. */
export async function startS3Backup(target: Target, fileName: string) {
  const stagingPath = await newS3StagingPath(fileName);
  await switchIfNeeded(target);
  const backupId = await startDatabaseBackup(target.connId, stagingPath, target.namespace);
  track(backupId, "backup", target, stagingPath);
  const backupStatus = await whenJobStatus(backupId);
  if (backupStatus === "cancelled") return { status: "cancelled" as const };
  if (backupStatus !== "completed") return null;
  const [uploadId, key] = await startS3Upload(stagingPath, target.namespace, fileName);
  track(uploadId, "upload", target, key);
  const uploadStatus = await whenJobStatus(uploadId);
  if (uploadStatus === "cancelled") return { status: "cancelled" as const };
  if (uploadStatus !== "completed") return null;
  return { key, stagingPath };
}

/** Download `key` to staging, restore it, then remove the staging file whatever the outcome. */
export async function startS3Restore(target: Target, key: string, continueOnError?: boolean, bucket?: string) {
  const [downloadId, stagingPath] = await startS3Download(key, bucket);
  track(downloadId, "download", target, key);
  // The download job cleans up its own partial file; a failed job may not own
  // the returned path at all (for example, if that path already existed).
  if (!(await whenJobDone(downloadId))) return false;
  try {
    await switchIfNeeded(target);
    const restoreId = await startDatabaseRestore(target.connId, stagingPath, target.namespace, continueOnError);
    track(restoreId, "restore", target, key);
    return await whenJobDone(restoreId);
  } finally {
    // A leftover staging file only wastes cache space; the restore outcome is what matters.
    await discardStagingFile(stagingPath).catch(() => undefined);
  }
}
