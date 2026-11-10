// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { isTauri } from "@tauri-apps/api/core";
import { DEFAULT_SETTINGS, useSettingsStore, type Settings } from "../../stores/settingsStore";
import { useConnectionStore } from "../connection/connectionStore";
import { McpPermissions } from "./McpPermissions";
import { getMcpConnectionReadOnly } from "./mcpPermissionsApi";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn(() => false) }));
vi.mock("./mcpPermissionsApi", () => ({ getMcpConnectionReadOnly: vi.fn() }));

function Harness({ initial }: { initial: Settings }) {
  const [draft, setDraft] = useState(initial);
  return <McpPermissions draft={draft} setDraft={setDraft} />;
}

beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(false);
  useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
  useConnectionStore.setState({ savedConnections: [] });
});
afterEach(cleanup);

describe("MCP permissions", () => {
  it("shows a dismissible notice when legacy permissions were migrated", () => {
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.mcp_access_migration_notice = true;
    render(<Harness initial={initial} />);
    expect(screen.getByText(/Existing MCP settings were converted/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(screen.queryByText(/Existing MCP settings were converted/i)).toBeNull();
  });

  it("shows when read-only mode overrides an enabled write permission", () => {
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.mcp_access.global.insert_data = "auto";
    render(<Harness initial={initial} />);
    expect(screen.getAllByText("Effective: Blocked by read-only mode (Global)").length).toBeGreaterThan(0);
  });

  it("updates a global permission and explains automatic access", () => {
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.mcp_read_only = false;
    render(<Harness initial={initial} />);
    expect(screen.getByText(/all local MCP clients/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "Insert data" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Ask every time"));
    expect(screen.getByText("Effective: Ask every time (Global)")).toBeTruthy();
  });

  it("shows a group override and allows returning to inheritance", () => {
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.mcp_read_only = false;
    initial.custom_groups = ["Development"];
    initial.mcp_access.global.insert_data = "manual";
    initial.mcp_access.groups.Development = { insert_data: "auto" };
    render(<Harness initial={initial} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Configure scope" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Connection group"));
    fireEvent.click(screen.getByRole("combobox", { name: "Choose group" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Development"));
    expect(screen.getByText("Effective: Run automatically (Group)")).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "Insert data" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Inherit"));
    expect(screen.getByText("Effective: Ask every time (Global)")).toBeTruthy();
  });

  it("shows a saved connection's read-only boundary", () => {
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.mcp_read_only = false;
    initial.mcp_access.global.insert_data = "auto";
    useConnectionStore.setState({ savedConnections: [{ id: "c", name: "Orders", db_type: "postgres", host: "localhost", port: 5432, database: "db", username: "", password: "", connection_string: "", advanced: { auto_commit: true, read_only: true, environment_tag: "development", environment_color: "" } }] });
    render(<Harness initial={initial} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Configure scope" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Connection"));
    fireEvent.click(screen.getByRole("combobox", { name: "Choose connection" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Orders"));
    expect(screen.getAllByText("Effective: Blocked by connection read-only mode (Global)").length).toBeGreaterThan(0);
  });

  it("uses the active connection boundary instead of stale saved settings", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(getMcpConnectionReadOnly).mockResolvedValue(false);
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.mcp_read_only = false;
    initial.mcp_access.global.insert_data = "auto";
    useConnectionStore.setState({ savedConnections: [{ id: "c", name: "Orders", db_type: "postgres", host: "localhost", port: 5432, database: "db", username: "", password: "", connection_string: "", advanced: { auto_commit: true, read_only: true, environment_tag: "development", environment_color: "" } }] });
    render(<Harness initial={initial} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Configure scope" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Connection"));
    fireEvent.click(screen.getByRole("combobox", { name: "Choose connection" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Orders"));
    const row = screen.getByRole("combobox", { name: "Insert data" }).closest(".flex.flex-wrap");
    if (!(row instanceof HTMLElement)) throw new Error("Missing permission row");
    await waitFor(() => expect(within(row).getByText("Effective: Run automatically (Global)")).toBeTruthy());
    expect(getMcpConnectionReadOnly).toHaveBeenCalledWith("c");
  });

  it("edits the existing group override when its spelling differs by case", () => {
    const initial = structuredClone(DEFAULT_SETTINGS);
    initial.mcp_read_only = false;
    initial.custom_groups = ["Development"];
    initial.mcp_access.groups.development = { insert_data: "manual" };
    render(<Harness initial={initial} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Configure scope" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Connection group"));
    fireEvent.click(screen.getByRole("combobox", { name: "Choose group" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("development"));
    expect(screen.getByText("Effective: Ask every time (Group)")).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "Insert data" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("Run automatically"));
    expect(screen.getByText("Effective: Run automatically (Group)")).toBeTruthy();
  });
});
