// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { EditorSettingsTab } from "./EditorSettingsTab";
import { SecuritySettingsTab } from "./SecurityAuditTabs";
import { DEFAULT_SETTINGS } from "../../stores/settingsStore";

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
});
