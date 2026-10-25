import { invoke } from "@tauri-apps/api/core";
import type { StartExportInput } from "./types";

/** Starts a background export; progress arrives on the `backup-status` event. */
export const startTableExport = (input: StartExportInput) =>
  invoke<string>("start_table_export", { input });

export const cancelExport = (jobId: string) =>
  invoke<void>("cancel_export", { jobId });
