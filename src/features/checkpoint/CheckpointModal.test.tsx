import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/api/path", () => ({ join: vi.fn(async (...parts: string[]) => parts.join("/")) }));
const dialog = vi.hoisted(() => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn(() => Promise.resolve()) }));
const api = vi.hoisted(() => ({
  listCheckpoints: vi.fn(),
  addCheckpoint: vi.fn(),
  updateCheckpoint: vi.fn(),
  deleteCheckpoint: vi.fn(),
  linkCheckpoint: vi.fn(),
}));
const backup = vi.hoisted(() => ({ startDatabaseBackup: vi.fn(), startDatabaseRestore: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("./checkpointApi", () => api);
vi.mock("../explorer/backupApi", () => backup);
vi.mock("../../shared/ds/Toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("../explorer/schemaApi", () => ({ switchMongoDb: vi.fn(() => Promise.resolve()) }));
const s3 = vi.hoisted(() => ({
  newS3StagingPath: vi.fn(),
  startS3Upload: vi.fn(),
  startS3Download: vi.fn(),
  discardStagingFile: vi.fn(() => Promise.resolve()),
  deleteS3Backup: vi.fn(() => Promise.resolve()),
  listS3Backups: vi.fn(),
}));
vi.mock("../cloud/s3Api", () => s3);

import { CheckpointModal } from "./CheckpointModal";
import { useBackupStore } from "../../stores/backupStore";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../stores/settingsStore";
import { useConnectionStore } from "../connection/connectionStore";
import type { ConnectionConfig } from "../../shared/types";

const version = {
  id: "cp1", connection_id: "c1", engine: "postgres", namespace: "public", name: "before migration",
  note: "", file_path: "/backups/public_v1.sql", created_at: "2026-09-26T10:00:00.000Z", file_exists: true,
};

function setConnection(advanced: Partial<NonNullable<ConnectionConfig["advanced"]>>) {
  useConnectionStore.setState({
    savedConnections: [{ id: "c1", name: "local", db_type: "postgres", advanced } as ConnectionConfig],
  });
}

const s3Config = {
  endpoint: "", region: "us-east-1", bucket: "b", prefix: "p", auth_mode: "default" as const, profile: "", access_key_id: "",
};

const openRestoreTab = async () => fireEvent.click(await screen.findByRole("tab", { name: /Restore from checkpoint/ }));

const openRowMenuItem = async (name: RegExp) => {
  fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
  fireEvent.click(await screen.findByRole("menuitem", { name }));
};

const renderModal = () => render(<CheckpointModal connId="c1" namespace="public" engine="postgres" onClose={vi.fn()} />);

describe("CheckpointModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBackupStore.setState({ jobs: [] });
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, backup: { default_dir: "/backups", s3: null } } });
    api.listCheckpoints.mockResolvedValue([version]);
    api.addCheckpoint.mockResolvedValue(version);
    backup.startDatabaseBackup.mockResolvedValue("job-1");
    setConnection({ read_only: false, environment_tag: "development" });
  });

  it("splits the modal into create and restore tabs, counting saved versions", async () => {
    renderModal();
    expect(screen.getByRole("tab", { name: /Create checkpoint/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByPlaceholderText(/Version name/)).toBeTruthy();
    expect(await screen.findByRole("tab", { name: "Restore from checkpoint (1)" })).toBeTruthy();
    expect(screen.queryByText("before migration")).toBeNull();
    await openRestoreTab();
    expect(screen.getByText("before migration")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Version name/)).toBeNull();
  });

  it("lists versions with their backup file path", async () => {
    renderModal();
    await openRestoreTab();
    expect(await screen.findByText("before migration")).toBeTruthy();
    expect(screen.getByText("/backups/public_v1.sql")).toBeTruthy();
  });

  it("warns when a version's backup file is missing", async () => {
    api.listCheckpoints.mockResolvedValue([{ ...version, file_exists: false }]);
    renderModal();
    await openRestoreTab();
    expect(await screen.findByText(/Backup file not found/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Restore this version/ })).toBeDisabled();
  });

  it("backs up into the default folder and records the version once the job completes", async () => {
    renderModal();
    fireEvent.change(screen.getByPlaceholderText(/Version name/), { target: { value: "v2" } });
    fireEvent.click(screen.getByRole("button", { name: /Back up & save version/ }));

    await waitFor(() => expect(backup.startDatabaseBackup).toHaveBeenCalled());
    const [connId, path, dbName] = backup.startDatabaseBackup.mock.calls[0];
    expect([connId, dbName]).toEqual(["c1", "public"]);
    expect(path).toMatch(/^\/backups\/public_v2_\d{8}-\d{6}\.sql$/);
    expect(api.addCheckpoint).not.toHaveBeenCalled();

    useBackupStore.getState().updateJob("job-1", "completed");
    await waitFor(() => expect(api.addCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({ connId: "c1", namespace: "public", name: "v2", filePath: path })
    ));
  });

  it("does not record a version when the backup fails", async () => {
    renderModal();
    fireEvent.change(screen.getByPlaceholderText(/Version name/), { target: { value: "v2" } });
    fireEvent.click(screen.getByRole("button", { name: /Back up & save version/ }));
    await waitFor(() => expect(backup.startDatabaseBackup).toHaveBeenCalled());

    useBackupStore.getState().updateJob("job-1", "failed", "disk full");
    await new Promise((r) => setTimeout(r, 0));
    expect(api.addCheckpoint).not.toHaveBeenCalled();
  });

  it("offers S3 only once it is configured", async () => {
    renderModal();
    expect(await screen.findByRole("radio", { name: /S3/ })).toBeDisabled();
  });

  it("backs up to S3 without asking for a path and records the object key", async () => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, backup: { default_dir: null, s3: s3Config } } });
    s3.newS3StagingPath.mockResolvedValue("/cache/s3-staging/u_x.sql");
    s3.startS3Upload.mockResolvedValue(["up-1", "p/public/x.sql"]);
    renderModal();
    fireEvent.click(await screen.findByRole("radio", { name: /S3/ }));
    expect(screen.queryByLabelText(/Backup file/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/Version name/), { target: { value: "v3" } });
    fireEvent.click(screen.getByRole("button", { name: /Back up & save version/ }));

    await waitFor(() => expect(backup.startDatabaseBackup).toHaveBeenCalledWith("c1", "/cache/s3-staging/u_x.sql", "public"));
    useBackupStore.getState().updateJob("job-1", "completed");
    await waitFor(() => expect(s3.startS3Upload).toHaveBeenCalled());
    useBackupStore.getState().updateJob("up-1", "completed");
    await waitFor(() => expect(api.addCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({ name: "v3", remoteKey: "p/public/x.sql" })
    ));
  });

  it("does not upload or save a checkpoint when the S3 backup is cancelled", async () => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, backup: { default_dir: null, s3: s3Config } } });
    s3.newS3StagingPath.mockResolvedValue("/cache/s3-staging/u_x.sql");
    renderModal();
    fireEvent.click(await screen.findByRole("radio", { name: /S3/ }));
    fireEvent.change(screen.getByPlaceholderText(/Version name/), { target: { value: "v3" } });
    fireEvent.click(screen.getByRole("button", { name: /Back up & save version/ }));
    await waitFor(() => expect(useBackupStore.getState().jobs.some((job) => job.id === "job-1")).toBe(true));
    await act(async () => { useBackupStore.getState().updateJob("job-1", "cancelled"); });
    expect(s3.startS3Upload).not.toHaveBeenCalled();
    expect(api.addCheckpoint).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining("Checkpoint saved"), "success");
  });

  it("restores an S3 version by downloading it first", async () => {
    api.listCheckpoints.mockResolvedValue([{ ...version, file_exists: false, remote_key: "p/public/v1.sql" }]);
    s3.startS3Download.mockResolvedValue(["dl-1", "/cache/s3-staging/d_v1.sql"]);
    renderModal();
    await openRestoreTab();
    expect(await screen.findByText("s3://p/public/v1.sql")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Restore this version/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Restore now/ }));

    await waitFor(() => expect(s3.startS3Download).toHaveBeenCalledWith("p/public/v1.sql", undefined));
  });

  it("closes the confirmation while the S3 restore is still running", async () => {
    api.listCheckpoints.mockResolvedValue([{ ...version, file_exists: false, remote_key: "p/public/v1.sql" }]);
    s3.startS3Download.mockResolvedValue(["dl-1", "/cache/s3-staging/d_v1.sql"]);
    renderModal();
    await openRestoreTab();
    fireEvent.click(screen.getByRole("button", { name: /Restore this version/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Restore now/ }));
    await waitFor(() => expect(s3.startS3Download).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: /Restore now/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Restore this version/ })).toBeDisabled();
    await act(async () => { useBackupStore.getState().updateJob("dl-1", "failed", "test cleanup"); });
    await waitFor(() => expect(screen.getByRole("button", { name: /Restore this version/ })).toBeEnabled());
  });

  it.each(["cancelled", "failed"] as const)("does not report success when an S3 checkpoint restore is %s", async (status) => {
    api.listCheckpoints.mockResolvedValue([{ ...version, file_exists: false, remote_key: "p/public/v1.sql" }]);
    s3.startS3Download.mockResolvedValue(["dl-1", "/cache/s3-staging/d_v1.sql"]);
    backup.startDatabaseRestore.mockResolvedValue("restore-1");
    renderModal();
    await openRestoreTab();
    fireEvent.click(screen.getByRole("button", { name: /Restore this version/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Restore now/ }));
    await waitFor(() => expect(useBackupStore.getState().jobs.some((job) => job.id === "dl-1")).toBe(true));
    useBackupStore.getState().updateJob("dl-1", "completed");
    await waitFor(() => expect(useBackupStore.getState().jobs.some((job) => job.id === "restore-1")).toBe(true));
    useBackupStore.getState().updateJob("restore-1", status);
    await waitFor(() => expect(s3.discardStagingFile).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("button", { name: /Restore now/ })).not.toBeInTheDocument());
    expect(toast).not.toHaveBeenCalledWith(expect.anything(), "success");
  });

  it("reports completion after an S3 checkpoint restore succeeds", async () => {
    api.listCheckpoints.mockResolvedValue([{ ...version, file_exists: false, remote_key: "p/public/v1.sql" }]);
    s3.startS3Download.mockResolvedValue(["dl-1", "/cache/s3-staging/d_v1.sql"]);
    backup.startDatabaseRestore.mockResolvedValue("restore-1");
    renderModal();
    await openRestoreTab();
    fireEvent.click(screen.getByRole("button", { name: /Restore this version/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Restore now/ }));
    await waitFor(() => expect(useBackupStore.getState().jobs.some((job) => job.id === "dl-1")).toBe(true));
    useBackupStore.getState().updateJob("dl-1", "completed");
    await waitFor(() => expect(useBackupStore.getState().jobs.some((job) => job.id === "restore-1")).toBe(true));
    useBackupStore.getState().updateJob("restore-1", "completed");
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Restore Completed!", "success"));
  });

  it("links a typed local path, prefilling the version name from it", async () => {
    api.linkCheckpoint.mockResolvedValue(version);
    renderModal();
    fireEvent.click(await screen.findByRole("radio", { name: /Use existing file/ }));
    expect(screen.getByText(/No backup is run/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Save version from file/ })).toBeDisabled();

    const input = screen.getByLabelText(/^Backup link/);
    fireEvent.change(input, { target: { value: "/shared/friend/public_v0.sql" } });
    fireEvent.blur(input);
    expect(screen.getByPlaceholderText(/Version name/)).toHaveValue("public_v0");
    fireEvent.click(screen.getByRole("button", { name: /Save version from file/ }));

    await waitFor(() => expect(api.linkCheckpoint).toHaveBeenCalledWith(
      { connId: "c1", namespace: "public", name: "public_v0", note: "", link: "/shared/friend/public_v0.sql" }
    ));
    expect(backup.startDatabaseBackup).not.toHaveBeenCalled();
  });

  it("offers three sources and disables S3 until it is configured", async () => {
    renderModal();
    fireEvent.click(await screen.findByRole("radio", { name: /Use existing file/ }));
    const sources = within(screen.getByRole("radiogroup", { name: "File source" })).getAllByRole("radio");
    expect(sources.map((o) => o.textContent)).toEqual(["Path or link", "Local file", "S3"]);
    expect(sources[2]).toBeDisabled();
  });

  it("links a local file picked with Browse", async () => {
    dialog.open.mockResolvedValue("/old/public_v0.sql");
    api.linkCheckpoint.mockResolvedValue(version);
    renderModal();
    fireEvent.click(await screen.findByRole("radio", { name: /Use existing file/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Local file" }));
    expect(screen.getByPlaceholderText(/No file chosen/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Browse/ }));
    expect(await screen.findByDisplayValue("/old/public_v0.sql")).toBeTruthy();
    expect(screen.getByPlaceholderText(/Version name/)).toHaveValue("public_v0");
    fireEvent.click(screen.getByRole("button", { name: /Save version from file/ }));
    await waitFor(() => expect(api.linkCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({ name: "public_v0", link: "/old/public_v0.sql" })
    ));
  });

  it("links a typed S3 link from another bucket", async () => {
    api.linkCheckpoint.mockResolvedValue(version);
    renderModal();
    fireEvent.click(await screen.findByRole("radio", { name: /Use existing file/ }));
    fireEvent.change(screen.getByLabelText(/^Backup link/), { target: { value: "s3://friend-bucket/dumps/v9.sql" } });
    fireEvent.change(screen.getByPlaceholderText(/Version name/), { target: { value: "from friend" } });
    fireEvent.click(screen.getByRole("button", { name: /Save version from file/ }));

    await waitFor(() => expect(api.linkCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({ name: "from friend", link: "s3://friend-bucket/dumps/v9.sql" })
    ));
  });

  it("fills the link from the S3 picker of the configured bucket", async () => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, backup: { default_dir: null, s3: s3Config } } });
    s3.listS3Backups.mockResolvedValue([{ key: "p/public/old.sql", size: 2048, last_modified: "2026-09-01T00:00:00Z" }]);
    renderModal();
    fireEvent.click(await screen.findByRole("radio", { name: /Use existing file/ }));
    fireEvent.click(screen.getByRole("radio", { name: "S3" }));
    fireEvent.click(await screen.findByText("p/public/old.sql"));
    expect(screen.getByPlaceholderText(/Version name/)).toHaveValue("old");
    api.linkCheckpoint.mockResolvedValue(version);
    fireEvent.click(screen.getByRole("button", { name: /Save version from file/ }));
    await waitFor(() => expect(api.linkCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({ name: "old", link: "s3://b/p/public/old.sql" })
    ));
  });

  it("restores a linked S3 version from its own bucket", async () => {
    api.listCheckpoints.mockResolvedValue([
      { ...version, file_exists: false, remote_key: "dumps/v9.sql", remote_bucket: "friend-bucket", linked: true },
    ]);
    s3.startS3Download.mockResolvedValue(["dl-1", "/cache/s3-staging/d_v9.sql"]);
    renderModal();
    await openRestoreTab();
    expect(await screen.findByText("s3://friend-bucket/dumps/v9.sql")).toBeTruthy();
    expect(screen.getByText("Linked")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Restore this version/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Restore now/ }));
    await waitFor(() => expect(s3.startS3Download).toHaveBeenCalledWith("dumps/v9.sql", "friend-bucket"));
  });

  it("never deletes the file behind a linked version", async () => {
    api.listCheckpoints.mockResolvedValue([{ ...version, linked: true }]);
    api.deleteCheckpoint.mockResolvedValue(undefined);
    renderModal();
    await openRestoreTab();
    await openRowMenuItem(/Delete version/);
    expect(screen.queryByLabelText(/Also delete the backup file/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await waitFor(() => expect(api.deleteCheckpoint).toHaveBeenCalledWith("c1", "cp1", false));
  });

  it("disables restore on read-only connections", async () => {
    setConnection({ read_only: true, environment_tag: "development" });
    renderModal();
    await openRestoreTab();
    expect(await screen.findByRole("button", { name: /Restore this version/ })).toBeDisabled();
  });

  it("deletes a version and optionally its file", async () => {
    api.deleteCheckpoint.mockResolvedValue(undefined);
    renderModal();
    await openRestoreTab();
    await openRowMenuItem(/Delete version/);
    fireEvent.click(screen.getByLabelText(/Also delete the backup file/));
    fireEvent.click(screen.getByRole("button", { name: /^Delete$/ }));

    await waitFor(() => expect(api.deleteCheckpoint).toHaveBeenCalledWith("c1", "cp1", true));
    await waitFor(() => expect(screen.queryByText("before migration")).toBeNull());
  });
});
