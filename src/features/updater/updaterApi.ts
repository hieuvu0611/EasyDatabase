import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { check, type DownloadEvent } from "@tauri-apps/plugin-updater";

export interface UpdateDownloadProgress {
  downloaded: number;
  total?: number;
  percent?: number;
}

export interface PendingUpdate {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  download: (onProgress?: (progress: UpdateDownloadProgress) => void) => Promise<void>;
  install: () => Promise<void>;
  close: () => Promise<void>;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function getAppVersion(): Promise<string> {
  if (!isTauriRuntime()) return "dev";
  try {
    return await getVersion();
  } catch {
    return "dev";
  }
}

export async function isUpdaterConfigured(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>("is_updater_configured");
  } catch {
    return false;
  }
}

export async function setUpdateExitBypass(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>("set_update_exit_bypass", { enabled });
}

export async function restartApp(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>("restart_app");
}

function clampPercent(downloaded: number, total?: number): number | undefined {
  if (!total || total <= 0) return undefined;
  return Math.min(100, Math.max(0, Math.round((downloaded / total) * 100)));
}

export async function checkForAppUpdate(): Promise<PendingUpdate | null> {
  if (!isTauriRuntime()) return null;
  const update = await check();
  if (!update) return null;

  return {
    version: update.version,
    currentVersion: update.currentVersion,
    date: update.date,
    body: update.body,
    download: async (onProgress) => {
      let downloaded = 0;
      let total: number | undefined;
      await update.download((event: DownloadEvent) => {
        if (event.event === "Started") {
          total = event.data.contentLength;
          downloaded = 0;
          onProgress?.({ downloaded, total, percent: total ? 0 : undefined });
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          onProgress?.({
            downloaded,
            total,
            percent: clampPercent(downloaded, total),
          });
        } else if (event.event === "Finished") {
          onProgress?.({
            downloaded,
            total,
            percent: 100,
          });
        }
      });
    },
    install: () => update.install(),
    close: () => update.close(),
  };
}
