import { startDatabaseBackup, startDatabaseRestore } from "../explorer/backupApi";
import { switchIfNeeded, track, whenJobDone } from "../checkpoint/checkpointJobs";
import { discardStagingFile, newS3StagingPath, startS3Download, startS3Upload } from "./s3Api";

interface Target {
  connId: string;
  namespace: string;
  engine: string;
}

/** Dump to a staging file, upload it; resolves the object key, or null if any job failed. */
export async function startS3Backup(target: Target, fileName: string) {
  const stagingPath = await newS3StagingPath(fileName);
  await switchIfNeeded(target);
  const backupId = await startDatabaseBackup(target.connId, stagingPath, target.namespace);
  track(backupId, "backup", target, stagingPath);
  if (!(await whenJobDone(backupId))) return null;
  const [uploadId, key] = await startS3Upload(stagingPath, target.namespace, fileName);
  track(uploadId, "upload", target, key);
  if (!(await whenJobDone(uploadId))) return null;
  return { key, stagingPath };
}

/** Download `key` to staging, restore it, then remove the staging file whatever the outcome. */
export async function startS3Restore(target: Target, key: string, continueOnError?: boolean, bucket?: string) {
  const [downloadId, stagingPath] = await startS3Download(key, bucket);
  track(downloadId, "download", target, key);
  try {
    if (!(await whenJobDone(downloadId))) return false;
    await switchIfNeeded(target);
    const restoreId = await startDatabaseRestore(target.connId, stagingPath, target.namespace, continueOnError);
    track(restoreId, "restore", target, key);
    return await whenJobDone(restoreId);
  } finally {
    // A leftover staging file only wastes cache space; the restore outcome is what matters.
    await discardStagingFile(stagingPath).catch(() => undefined);
  }
}
