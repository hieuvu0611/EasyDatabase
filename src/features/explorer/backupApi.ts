import { invoke } from "@tauri-apps/api/core";
import { waitForBackupStatusListener } from "../../stores/backupStore";

export const startDatabaseBackup = async (
  connId: string,
  outputPath: string,
  dbName?: string
) => {
  await waitForBackupStatusListener();
  return invoke<string>("start_database_backup", { connId, outputPath, dbName });
};

export const startDatabaseRestore = async (
  connId: string,
  filePath: string,
  dbName?: string,
  continueOnError?: boolean
) => {
  await waitForBackupStatusListener();
  return invoke<string>("start_database_restore", {
    connId,
    filePath,
    dbName,
    continueOnError,
  });
};

export const restoreDatabaseBackup = (connId: string, filePath: string) =>
  invoke<void>("restore_database_backup", { connId, filePath });

export const cancelDatabaseBackup = (jobId: string) =>
  invoke<void>("cancel_database_backup", { jobId });

export const cancelDatabaseRestore = (jobId: string) =>
  invoke<void>("cancel_database_restore", { jobId });
