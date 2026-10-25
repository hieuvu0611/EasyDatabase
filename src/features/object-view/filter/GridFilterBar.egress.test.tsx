// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { GridFilterBar } from "./GridFilterBar";
import { useSettingsStore, DEFAULT_SETTINGS } from "../../../stores/settingsStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("grid filter AI honours the privacy settings", () => {
  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), loaded: true });
  });

  it("does not call the provider for a blocked table", () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ai.context_blacklist_tables = ["secret_tokens"];
    useSettingsStore.setState({ settings, loaded: true });

    render(
      <GridFilterBar
        connId="c1" table="secret_tokens" engine="postgres"
        columns={[{ name: "id", data_type: "int" }] as never}
        appliedFilter="" isPaused={false}
        onApplyFilter={vi.fn()} onTogglePause={vi.fn()} onClearFilter={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask AI to filter" }));
    const input = screen.getByPlaceholderText(/Ask AI to filter…/);
    fireEvent.change(input, { target: { value: "tokens created today" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(invoke).not.toHaveBeenCalledWith("generate_filters", expect.anything());
  });

  it("still calls the provider when the table is not blocked", () => {
    vi.mocked(invoke).mockResolvedValue("[]" as never);
    render(
      <GridFilterBar
        connId="c1" table="users" engine="postgres"
        columns={[{ name: "id", data_type: "int" }] as never}
        appliedFilter="" isPaused={false}
        onApplyFilter={vi.fn()} onTogglePause={vi.fn()} onClearFilter={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask AI to filter" }));
    const input = screen.getByPlaceholderText(/Ask AI to filter…/);
    fireEvent.change(input, { target: { value: "active users" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(invoke).toHaveBeenCalledWith("generate_filters", expect.anything());
  });
});
