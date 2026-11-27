// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, renderHook } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { EditorSettingsTab } from "./EditorSettingsTab";
import { GeneralSettingsTab } from "./GeneralSettingsTab";
import { SecuritySettingsTab } from "./SecurityAuditTabs";
import { SettingsShell, sanitize } from "./SettingsShell";
import { useExplorerGroups } from "../explorer/useExplorerGroups";
import { useUpdaterStore } from "../updater/updaterStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "../../stores/settingsStore";
import { ToastProvider } from "../../shared/ui/Toast";
import type { ConnectionConfig } from "../../shared/types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({
    settings: structuredClone(DEFAULT_SETTINGS),
    loaded: true,
  });
});

afterEach(cleanup);

describe("settings tabs", () => {
  it("toggles the WHERE safety switch through setQuery", () => {
    const setQuery = vi.fn();
    render(
      <EditorSettingsTab
        draft={structuredClone(DEFAULT_SETTINGS)}
        setEditor={vi.fn()}
        setQuery={setQuery}
      />
    );
    fireEvent.click(screen.getAllByRole("switch")[3]);
    expect(setQuery).toHaveBeenCalledWith(
      "danger_warning_no_where",
      !DEFAULT_SETTINGS.query.danger_warning_no_where
    );
  });

  it("shows master password as an info alert, not a control", () => {
    render(
      <SecuritySettingsTab
        draft={structuredClone(DEFAULT_SETTINGS)}
        setSecurity={vi.fn()}
      />
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(2);
  });

  it("sanitizes invalid or out-of-range integer fields before saving", () => {
    const dirty = structuredClone(DEFAULT_SETTINGS);
    dirty.editor.tab_size = Number.NaN;
    dirty.query.default_limit = 0;
    dirty.query.max_rows_in_memory = 10;
    dirty.mcp_port = 99999;

    const clean = sanitize(dirty);
    expect(clean.editor.tab_size).toBe(4);
    expect(clean.query.default_limit).toBe(500);
    expect(clean.query.max_rows_in_memory).toBe(100);
    expect(clean.mcp_port).toBe(65535);
  });

  it("flushes pending changes immediately when closing Settings before debounce expires", () => {
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "load_saved_connections") return [];
      if (cmd === "save_settings") return (args as { settings: unknown }).settings;
      return {};
    });

    const onClose = vi.fn();
    render(
      <ToastProvider>
        <SettingsShell onClose={onClose} initialTab="editor" />
      </ToastProvider>
    );

    // Toggle format_on_save switch
    fireEvent.click(screen.getAllByRole("switch")[0]);
    // Immediately click Close before the 700ms debounce timer fires
    fireEvent.click(screen.getByRole("button", { name: /close|đóng/i }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().settings.editor.format_on_save).toBe(true);
    expect(invoke).toHaveBeenCalledWith(
      "save_settings",
      expect.objectContaining({
        settings: expect.objectContaining({
          editor: expect.objectContaining({ format_on_save: true }),
        }),
      })
    );
  });

  it("does not overwrite settings with DEFAULT_SETTINGS in useExplorerGroups before settings are loaded", () => {
    vi.mocked(invoke).mockResolvedValue(structuredClone(DEFAULT_SETTINGS));
    useSettingsStore.setState({
      settings: structuredClone(DEFAULT_SETTINGS),
      loaded: false,
    });

    const conns: ConnectionConfig[] = [
      {
        id: "conn-1",
        name: "Prod DB",
        db_type: "postgres",
        host: "localhost",
        port: 5432,
        username: "postgres",
        password: "",
        database: "app",
        group: "Production",
      },
    ];

    const { rerender } = renderHook(
      () => useExplorerGroups(conns, conns, ""),
      { wrapper: ToastProvider }
    );

    // While loaded is false, save_settings must NOT be called
    expect(invoke).not.toHaveBeenCalledWith("save_settings", expect.anything());

    // Once settings finish loading (with custom language "vi"), useExplorerGroups syncs custom_groups preserving language "vi"
    useSettingsStore.setState({
      settings: { ...structuredClone(DEFAULT_SETTINGS), language: "vi" },
      loaded: true,
    });
    rerender();

    expect(invoke).toHaveBeenCalledWith(
      "save_settings",
      expect.objectContaining({
        settings: expect.objectContaining({
          language: "vi",
          custom_groups: ["Production"],
        }),
      })
    );
  });

  it("toggles auto_check_updates and runs manual check from GeneralSettingsTab", () => {
    const set = vi.fn();
    const checkSpy = vi.fn(async () => {});
    useUpdaterStore.setState({
      currentVersion: "0.1.0",
      status: "up-to-date",
      checkForUpdates: checkSpy,
    });

    render(
      <GeneralSettingsTab
        draft={structuredClone(DEFAULT_SETTINGS)}
        setDraft={vi.fn()}
        set={set}
        themePref="system"
        setThemePref={vi.fn()}
      />
    );

    expect(screen.getByText(/Current version: v0\.1\.0/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: /Automatically check for updates/i }));
    expect(set).toHaveBeenCalledWith("auto_check_updates", false);

    fireEvent.click(screen.getByRole("button", { name: /Check for Updates/i }));
    expect(checkSpy).toHaveBeenCalledWith({ silent: false });
  });
});
