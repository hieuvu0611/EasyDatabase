import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, useSettingsStore } from "../../stores/settingsStore";
import { BackupModal } from "./BackupModal";

const mocks = vi.hoisted(() => ({ startS3Backup: vi.fn(), toast: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("../cloud/s3Jobs", () => ({ startS3Backup: mocks.startS3Backup }));
vi.mock("../../shared/ui/Toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

describe("S3 backup notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, backup: { default_dir: null, s3: {
      endpoint: "", region: "us-east-1", bucket: "b", prefix: "p", auth_mode: "default", profile: "", access_key_id: "",
    } } } });
  });

  it.each([
    [{ status: "cancelled" }, "Backup cancelled", "info"],
    [null, "Upload to S3 failed", "error"],
    [{ key: "p/public/a.sql", stagingPath: "/tmp/a.sql" }, "Uploaded to S3: p/public/a.sql", "success"],
  ])("reports the outcome of an S3 backup", async (result, message, tone) => {
    mocks.startS3Backup.mockResolvedValue(result);
    render(<BackupModal connId="c1" dbName="public" engine="postgres" onClose={vi.fn()} onSuccess={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /S3/ }));
    fireEvent.click(screen.getByRole("button", { name: /Start backup/i }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(message, tone));
    if (result && "status" in result) expect(mocks.toast).not.toHaveBeenCalledWith("Upload to S3 failed", "error");
  });
});
