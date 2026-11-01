import { join } from "@tauri-apps/api/path";
import { useBackupStore, type JobStatus, type JobType } from "../../stores/backupStore";
import { startDatabaseBackup, startDatabaseRestore } from "../explorer/backupApi";
import { startS3Backup, startS3Restore } from "../cloud/s3Jobs";
import { addCheckpoint, linkCheckpoint } from "./checkpointApi";
import { useCheckpointRevision } from "./useCheckpoints";

export const backupExtension = (engine: string) => (engine === "mongodb" ? "json" : "sql");

/** `<namespace>_<name>_<yyyymmdd-hhmmss>.<ext>`, with the name reduced to file-safe characters. */
export function backupFileName(namespace: string, name: string, engine: string) {
  const slug = name.trim().replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 40) || "backup";
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return `${namespace}_${slug}_${stamp}.${backupExtension(engine)}`;
}

/** `<dir>/<backupFileName>`. */
export async function defaultBackupPath(dir: string, namespace: string, name: string, engine: string) {
  return join(dir, backupFileName(namespace, name, engine));
}

export interface CheckpointTarget {
  connId: string;
  namespace: string;
  engine: string;
}

/** Retained as a no-op; backup/restore jobs pass `namespace` (`dbName`) directly per operation. */
export async function switchIfNeeded(_target: CheckpointTarget) {}

export function track(id: string, type: JobType, { connId, namespace }: CheckpointTarget, filePath: string) {
  useBackupStore.getState().addJob({
    id,
    type,
    connId,
    dbName: namespace,
    filePath,
    outputPath: filePath,
    status: "running",
    progress: 0,
    startTime: Date.now(),
  });
}

/** Resolve once job `id` leaves "running", even if the modal that started it has closed. */
export function whenJobStatus(id: string) {
  return new Promise<Exclude<JobStatus, "running">>((resolve) => {
    const current = useBackupStore.getState().jobs.find((job) => job.id === id);
    if (current && current.status !== "running") {
      resolve(current.status);
      return;
    }
    const unsubscribe = useBackupStore.subscribe((s) => {
      const job = s.jobs.find((j) => j.id === id);
      if (job && job.status !== "running") {
        unsubscribe();
        resolve(job.status);
      }
    });
  });
}

export async function whenJobDone(id: string) {
  return (await whenJobStatus(id)) === "completed";
}

/** Run a regular backup job, then record it as a named version when it completes. */
export async function startCheckpointBackup(target: CheckpointTarget, version: { name: string; note: string; filePath: string }) {
  await switchIfNeeded(target);
  const jobId = await startDatabaseBackup(target.connId, version.filePath, target.namespace);
  track(jobId, "backup", target, version.filePath);
  const isCompleted = await whenJobDone(jobId);
  if (!isCompleted) return false;
  await addCheckpoint({ connId: target.connId, namespace: target.namespace, ...version });
  useCheckpointRevision.getState().bump();
  return true;
}

/** S3 variant of `startCheckpointBackup`: same record, plus the object key. */
export async function startCheckpointS3Backup(target: CheckpointTarget, version: { name: string; note: string; fileName: string }) {
  const uploaded = await startS3Backup(target, version.fileName);
  if (!uploaded || "status" in uploaded) return false;
  await addCheckpoint({
    connId: target.connId,
    namespace: target.namespace,
    name: version.name,
    note: version.note,
    filePath: uploaded.stagingPath,
    remoteKey: uploaded.key,
  });
  useCheckpointRevision.getState().bump();
  return true;
}

/** Record a typed link (local path or `s3://bucket/key`) as a version; no backup runs. */
export async function linkExistingCheckpoint(target: CheckpointTarget, version: { name: string; note: string }, link: string) {
  await linkCheckpoint({ connId: target.connId, namespace: target.namespace, ...version, link });
  useCheckpointRevision.getState().bump();
}

export async function startCheckpointRestore(target: CheckpointTarget, cp: { file_path: string; remote_key?: string; remote_bucket?: string }) {
  if (cp.remote_key) {
    return startS3Restore(target, cp.remote_key, undefined, cp.remote_bucket);
  }
  await switchIfNeeded(target);
  const jobId = await startDatabaseRestore(target.connId, cp.file_path, target.namespace);
  track(jobId, "restore", target, cp.file_path);
  return true;
}
