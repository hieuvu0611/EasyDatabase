// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { UpdateBanner } from "./UpdateBanner";
import { UpdateModal } from "./UpdateModal";
import { useUpdaterStore } from "./updaterStore";
import { useBackupStore } from "../../stores/backupStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "../../stores/settingsStore";

vi.mock("./updaterApi", () => ({
  isTauriRuntime: vi.fn(() => true),
  getAppVersion: vi.fn(async () => "0.1.0"),
  isUpdaterConfigured: vi.fn(async () => true),
  checkForAppUpdate: vi.fn(async () => null),
  setUpdateExitBypass: vi.fn(async () => {}),
  restartApp: vi.fn(async () => {}),
}));

describe("UpdateModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      settings: structuredClone(DEFAULT_SETTINGS),
      loaded: true,
    });
    useBackupStore.setState({ jobs: [], pendingEvents: {} });
    useUpdaterStore.getState().resetForTest();
  });

  afterEach(cleanup);

  it("renders version diff, release notes, and active job warning", () => {
    useBackupStore.setState({
      jobs: [
        {
          id: "job-1",
          connId: "conn-1",
          outputPath: "/tmp/out.sql",
          status: "running",
          startTime: Date.now(),
        },
      ],
    });
    useUpdaterStore.setState({
      status: "available",
      currentVersion: "0.1.0",
      available: { version: "0.2.0", body: "- Faster queries" },
      modalOpen: true,
    });

    render(<UpdateModal />);
    expect(screen.getByText(/0\.1\.0 -> v0\.2\.0/)).toBeInTheDocument();
    expect(screen.getByText("- Faster queries")).toBeInTheDocument();
    expect(screen.getByText(/backup, restore, or export job/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Download Update/i })).toBeInTheDocument();
  });

  it("shows download progress bar and install button when ready", () => {
    useUpdaterStore.setState({
      status: "downloading",
      currentVersion: "0.1.0",
      available: { version: "0.2.0" },
      progress: { downloaded: 512 * 1024, total: 1024 * 1024, percent: 50 },
      modalOpen: true,
    });

    const { rerender } = render(<UpdateModal />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");

    const installMock = vi.fn(async () => {});
    useUpdaterStore.setState({
      status: "ready",
      installAndRestart: installMock,
    });
    rerender(<UpdateModal />);

    fireEvent.click(screen.getByRole("button", { name: /Install & Restart/i }));
    expect(installMock).toHaveBeenCalledTimes(1);
  });
});

describe("UpdateBanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      settings: structuredClone(DEFAULT_SETTINGS),
      loaded: true,
    });
    useUpdaterStore.getState().resetForTest();
  });

  afterEach(cleanup);

  it("shows startup notification banner for an available update, opens modal, and hides on dismiss", () => {
    useUpdaterStore.setState({
      status: "available",
      currentVersion: "0.1.0",
      available: { version: "0.2.0" },
      modalOpen: false,
    });

    render(<UpdateBanner />);
    expect(screen.getByTestId("update-banner")).toBeInTheDocument();
    expect(screen.getByText(/EasyDatabase v0\.2\.0 is available/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /View Update/i }));
    expect(useUpdaterStore.getState().modalOpen).toBe(true);

    act(() => {
      useUpdaterStore.setState({ modalOpen: false });
    });
    fireEvent.click(screen.getByRole("button", { name: /Dismiss update notification/i }));
    expect(screen.queryByTestId("update-banner")).toBeNull();
  });

  it("prompts to install and restart when update download is ready", () => {
    useUpdaterStore.setState({
      status: "ready",
      currentVersion: "0.1.0",
      available: { version: "0.2.0" },
      modalOpen: false,
    });

    render(<UpdateBanner />);
    expect(screen.getByText(/downloaded and ready to install/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Install & Restart/i })).toBeInTheDocument();
  });
});
