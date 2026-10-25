import { invoke } from "@tauri-apps/api/core";

export const startDatabaseBackup = (
  connId: string,
  outputPath: string,
  dbName?: string
) =>
  invoke<string>("start_database_backup", { connId, outputPath, dbName });

export const startDatabaseRestore = (
  connId: string,
  filePath: string,
  dbName?: string,
  continueOnError?: boolean
) =>
  invoke<string>("start_database_restore", {
    connId,
    filePath,
    dbName,
    continueOnError,
  });

export const restoreDatabaseBackup = (connId: string, filePath: string) =>
  invoke<void>("restore_database_backup", { connId, filePath });
