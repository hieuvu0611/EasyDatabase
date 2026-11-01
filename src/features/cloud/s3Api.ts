import { invoke } from "@tauri-apps/api/core";
import type { RemoteObject } from "./s3Types";
import { waitForBackupStatusListener } from "../../stores/backupStore";

export const saveS3Secret = (secret: string) => invoke<void>("save_s3_secret", { secret });
export const hasS3Secret = () => invoke<boolean>("has_s3_secret");
export const testS3Connection = () => invoke<void>("test_s3_connection");
export const listS3Backups = (namespace: string) => invoke<RemoteObject[]>("list_s3_backups", { namespace });
export const newS3StagingPath = (fileName: string) => invoke<string>("new_s3_staging_path", { fileName });
/** Resolves `[jobId, objectKey]`. */
export const startS3Upload = async (stagingPath: string, namespace: string, fileName: string) => {
  await waitForBackupStatusListener();
  return invoke<[string, string]>("start_s3_upload", { stagingPath, namespace, fileName });
};
/** Resolves `[jobId, stagingPath]`. */
/** `bucket` defaults to the configured one; set it for linked `s3://other-bucket/...` versions. */
export const startS3Download = async (key: string, bucket?: string) => {
  await waitForBackupStatusListener();
  return invoke<[string, string]>("start_s3_download", { key, bucket: bucket ?? null });
};
export const deleteS3Backup = (key: string) => invoke<void>("delete_s3_backup", { key });
export const discardStagingFile = (path: string) => invoke<void>("discard_staging_file", { path });
export const cancelS3Transfer = (jobId: string) => invoke<void>("cancel_s3_transfer", { jobId });
