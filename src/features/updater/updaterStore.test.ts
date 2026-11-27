// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUpdaterStore } from "./updaterStore";
import * as updaterApi from "./updaterApi";

vi.mock("./updaterApi", () => ({
  isTauriRuntime: vi.fn(() => true),
  getAppVersion: vi.fn(async () => "0.1.0"),
  isUpdaterConfigured: vi.fn(async () => true),
  checkForAppUpdate: vi.fn(async () => null),
  setUpdateExitBypass: vi.fn(async () => {}),
  restartApp: vi.fn(async () => {}),
}));

describe("useUpdaterStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUpdaterStore.getState().resetForTest();
    vi.mocked(updaterApi.isTauriRuntime).mockReturnValue(true);
    vi.mocked(updaterApi.isUpdaterConfigured).mockResolvedValue(true);
    vi.mocked(updaterApi.getAppVersion).mockResolvedValue("0.1.0");
  });

  it("marks status unconfigured when updater pubkey/endpoint is absent", async () => {
    vi.mocked(updaterApi.isUpdaterConfigured).mockResolvedValue(false);
    await useUpdaterStore.getState().initVersion();

    const state = useUpdaterStore.getState();
    expect(state.configured).toBe(false);
    expect(state.status).toBe("unconfigured");
  });

  it("suppresses network errors during silent startup checks", async () => {
    vi.mocked(updaterApi.checkForAppUpdate).mockRejectedValue(new Error("offline"));
    await useUpdaterStore.getState().checkForUpdates({ silent: true });

    const state = useUpdaterStore.getState();
    expect(state.status).toBe("idle");
    expect(state.error).toBeNull();
  });

  it("surfaces errors during manual checks", async () => {
    vi.mocked(updaterApi.checkForAppUpdate).mockRejectedValue(new Error("network timeout"));
    await useUpdaterStore.getState().checkForUpdates({ silent: false });

    const state = useUpdaterStore.getState();
    expect(state.status).toBe("error");
    expect(state.error).toContain("network timeout");
  });

  it("downloads update progress and enables exit bypass before installAndRestart", async () => {
    const callOrder: string[] = [];
    const installMock = vi.fn(async () => {
      callOrder.push("install");
    });
    vi.mocked(updaterApi.setUpdateExitBypass).mockImplementation(async (enabled) => {
      callOrder.push(`bypass:${enabled}`);
    });
    vi.mocked(updaterApi.restartApp).mockImplementation(async () => {
      callOrder.push("restart");
    });
    vi.mocked(updaterApi.checkForAppUpdate).mockResolvedValue({
      version: "0.2.0",
      currentVersion: "0.1.0",
      body: "New features",
      download: async (onProgress) => {
        onProgress?.({ downloaded: 50, total: 100, percent: 50 });
        onProgress?.({ downloaded: 100, total: 100, percent: 100 });
      },
      install: installMock,
      close: async () => {},
    });

    await useUpdaterStore.getState().checkForUpdates({ silent: false });
    expect(useUpdaterStore.getState().status).toBe("available");
    expect(useUpdaterStore.getState().modalOpen).toBe(true);

    await useUpdaterStore.getState().downloadUpdate();
    expect(useUpdaterStore.getState().status).toBe("ready");
    expect(useUpdaterStore.getState().progress?.percent).toBe(100);

    await useUpdaterStore.getState().installAndRestart();
    expect(callOrder).toEqual(["bypass:true", "install", "restart"]);
  });

  it("rolls back exit bypass if install fails", async () => {
    vi.mocked(updaterApi.checkForAppUpdate).mockResolvedValue({
      version: "0.2.0",
      currentVersion: "0.1.0",
      download: async () => {},
      install: async () => {
        throw new Error("permission denied");
      },
      close: async () => {},
    });

    await useUpdaterStore.getState().checkForUpdates({ silent: false });
    await useUpdaterStore.getState().downloadUpdate();
    await useUpdaterStore.getState().installAndRestart();

    expect(updaterApi.setUpdateExitBypass).toHaveBeenNthCalledWith(1, true);
    expect(updaterApi.setUpdateExitBypass).toHaveBeenNthCalledWith(2, false);
    expect(useUpdaterStore.getState().status).toBe("error");
    expect(useUpdaterStore.getState().error).toContain("permission denied");
  });
});
