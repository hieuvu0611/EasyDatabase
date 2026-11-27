import { create } from "zustand";
import {
  checkForAppUpdate,
  getAppVersion,
  isTauriRuntime,
  isUpdaterConfigured,
  restartApp,
  setUpdateExitBypass,
  type PendingUpdate,
  type UpdateDownloadProgress,
} from "./updaterApi";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error"
  | "unconfigured";

export interface AvailableUpdateInfo {
  version: string;
  date?: string;
  body?: string;
}

export interface UpdaterState {
  status: UpdaterStatus;
  configured: boolean | null;
  currentVersion: string;
  available: AvailableUpdateInfo | null;
  progress: UpdateDownloadProgress | null;
  error: string | null;
  lastCheckedAt: number | null;
  dismissedVersion: string | null;
  modalOpen: boolean;
  initVersion: () => Promise<void>;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  downloadUpdate: () => Promise<void>;
  installAndRestart: () => Promise<void>;
  openModal: () => void;
  closeModal: () => void;
  dismissAvailable: () => void;
  resetForTest: () => void;
}

let activePendingUpdate: PendingUpdate | null = null;

function releasePendingUpdate(): void {
  const prev = activePendingUpdate;
  activePendingUpdate = null;
  if (prev) {
    void prev.close().catch(() => {});
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  status: "idle",
  configured: null,
  currentVersion: "dev",
  available: null,
  progress: null,
  error: null,
  lastCheckedAt: null,
  dismissedVersion: null,
  modalOpen: false,

  initVersion: async () => {
    const [currentVersion, configured] = await Promise.all([
      getAppVersion(),
      isUpdaterConfigured(),
    ]);
    set({
      currentVersion,
      configured,
      ...(configured ? {} : { status: "unconfigured" as const }),
    });
  },

  checkForUpdates: async (options) => {
    const silent = options?.silent ?? false;
    const state = get();
    if (
      state.status === "checking" ||
      state.status === "downloading" ||
      state.status === "installing"
    ) {
      return;
    }

    if (!isTauriRuntime()) {
      set({ configured: false, status: "unconfigured", error: null });
      return;
    }

    let configured = state.configured;
    if (configured === null) {
      configured = await isUpdaterConfigured();
      set({ configured });
    }
    if (!configured) {
      set({ status: "unconfigured", error: null });
      return;
    }

    const previousStatus = state.status;
    set({ status: "checking", error: null });

    try {
      const pending = await checkForAppUpdate();
      const now = Date.now();
      if (!pending) {
        releasePendingUpdate();
        set({
          status: "up-to-date",
          available: null,
          progress: null,
          error: null,
          lastCheckedAt: now,
        });
        return;
      }

      releasePendingUpdate();
      activePendingUpdate = pending;
      set({
        status: "available",
        currentVersion: pending.currentVersion || get().currentVersion,
        available: {
          version: pending.version,
          date: pending.date,
          body: pending.body,
        },
        progress: null,
        error: null,
        lastCheckedAt: now,
        ...(silent ? {} : { dismissedVersion: null, modalOpen: true }),
      });
    } catch (err) {
      if (silent) {
        set({
          status: previousStatus,
          error: null,
        });
        return;
      }
      set({
        status: "error",
        error: errorMessage(err),
      });
    }
  },

  downloadUpdate: async () => {
    const pending = activePendingUpdate;
    if (!pending) {
      set({ status: "error", error: "No pending update available to download." });
      return;
    }
    const status = get().status;
    if (status === "downloading" || status === "installing") return;

    set({
      status: "downloading",
      progress: { downloaded: 0 },
      error: null,
    });

    try {
      await pending.download((progress) => {
        set({ progress });
      });
      set((s) => ({
        status: "ready",
        progress: s.progress ? { ...s.progress, percent: 100 } : { downloaded: 0, percent: 100 },
        error: null,
      }));
    } catch (err) {
      set({
        status: "error",
        error: errorMessage(err),
      });
    }
  },

  installAndRestart: async () => {
    const pending = activePendingUpdate;
    if (!pending) {
      set({ status: "error", error: "No downloaded update available to install." });
      return;
    }
    if (get().status === "installing") return;

    set({ status: "installing", error: null });
    try {
      await setUpdateExitBypass(true);
      await pending.install();
      await restartApp();
    } catch (err) {
      await setUpdateExitBypass(false).catch(() => {});
      set({
        status: "error",
        error: errorMessage(err),
      });
    }
  },

  openModal: () => set({ modalOpen: true }),
  closeModal: () => set({ modalOpen: false }),
  dismissAvailable: () =>
    set((s) => ({
      modalOpen: false,
      dismissedVersion: s.available?.version ?? s.dismissedVersion,
    })),

  resetForTest: () => {
    releasePendingUpdate();
    set({
      status: "idle",
      configured: null,
      currentVersion: "dev",
      available: null,
      progress: null,
      error: null,
      lastCheckedAt: null,
      dismissedVersion: null,
      modalOpen: false,
    });
  },
}));
