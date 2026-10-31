import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { useBackupStore, type BackupJob } from "../../stores/backupStore";
import { BackupProgressWidget } from "./BackupProgressWidget";

const job: BackupJob = {
  id: "upload-1", type: "upload", connId: "conn", outputPath: "backup.sql",
  status: "cancelled", startTime: 0,
};

describe("backup progress", () => {
  beforeEach(() => useBackupStore.setState({ jobs: [], pendingEvents: {} }));

  it("explains possible leftover parts when an upload is cancelled", async () => {
    useBackupStore.setState({ jobs: [job] });
    render(<BackupProgressWidget />);
    expect(await screen.findByText(/Some uploaded parts may remain/)).toBeInTheDocument();
  });

  it("does not show an upload cleanup warning for a cancelled download", async () => {
    useBackupStore.setState({ jobs: [{ ...job, type: "download" }] });
    render(<BackupProgressWidget />);
    expect(await screen.findByText("backup.sql")).toBeInTheDocument();
    expect(screen.queryByText(/Some uploaded parts may remain/)).not.toBeInTheDocument();
  });
});
