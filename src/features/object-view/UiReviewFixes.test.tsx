import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { DdlShell } from "./DdlShell";
import { IndexesShell } from "./IndexesShell";
import { ConnectionDialogShell } from "../connection/ConnectionDialogShell";
import { WorkspaceTabBar } from "../workspace/WorkspaceTabBar";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import * as objectApi from "./objectApi";

vi.mock("./objectApi", () => ({
  describeTable: vi.fn(),
  listIndexes: vi.fn(),
  listForeignKeys: vi.fn(),
  ensureMongoDb: vi.fn(),
}));

vi.mock("../connection/connectionApi", () => ({
  saveConnection: vi.fn(),
  connectConnection: vi.fn(),
  testConnection: vi.fn(),
}));

describe("UI/UX Review Fixes (UI-06, UI-07, UI-08, UI-09)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(objectApi.ensureMongoDb).mockResolvedValue(undefined);
  });

  it("UI-06: traps Tab and Shift+Tab focus strictly inside ConnectionDialogShell modal", () => {
    const onClose = vi.fn();
    render(
      <div>
        <button type="button" data-testid="background-btn">
          Background Button
        </button>
        <ConnectionDialogShell onClose={onClose} />
      </div>
    );

    // jsdom has no layout, so offsetParent is always null; the ds focus trap skips such nodes.
    const offsetParent = vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    expect(focusable.length).toBeGreaterThan(2);

    const firstEl = focusable[0];
    const lastEl = focusable[focusable.length - 1];

    // Focus first element inside modal and press Shift+Tab -> wraps to last element inside modal
    firstEl.focus();
    expect(document.activeElement).toBe(firstEl);
    fireEvent.keyDown(firstEl, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(lastEl);
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Press Tab on last element -> wraps back to first element inside modal
    fireEvent.keyDown(lastEl, { key: "Tab", shiftKey: false });
    expect(document.activeElement).toBe(firstEl);
    expect(dialog.contains(document.activeElement)).toBe(true);
    offsetParent.mockRestore();
  });

  it("UI-07: scrolls active tab into view and provides an Open Tabs overflow switcher in WorkspaceTabBar", () => {
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    useWorkspaceStore.setState({
      openObjects: [
        {
          id: "tab-1",
          connId: "c1",
          type: "table",
          table: "app_config",
          label: "app_config",
          engine: "postgres",
        },
        {
          id: "tab-2",
          connId: "c1",
          type: "er-diagram",
          table: "",
          label: "ER Diagram",
          engine: "postgres",
        },
        {
          id: "tab-3",
          connId: "c1",
          type: "compare-sync",
          table: "",
          label: "Compare & Sync",
          engine: "postgres",
        },
      ],
      activeObjectId: "tab-1",
    });

    render(<WorkspaceTabBar />);
    expect(scrollIntoViewMock).toHaveBeenCalled();

    scrollIntoViewMock.mockClear();
    act(() => {
      useWorkspaceStore.setState({ activeObjectId: "tab-3" });
    });
    expect(scrollIntoViewMock).toHaveBeenCalled();

    const overflowBtn = screen.getByRole("button", { name: "All tabs" });
    fireEvent.click(overflowBtn);
    const overflowMenu = screen.getByRole("menu");
    expect(overflowMenu.textContent).toContain("Compare & Sync");
  });

  it("UI-08: displays approximate DDL metadata notice in DdlShell", async () => {
    vi.mocked(objectApi.describeTable).mockResolvedValue([
      { name: "id", data_type: "integer", nullable: false, is_pk: true },
      { name: "key", data_type: "varchar(255)", nullable: false, is_pk: false },
    ]);

    render(
      <DdlShell
        object={{
          id: "obj-1",
          connId: "c1",
          type: "table",
          table: "app_config",
          label: "app_config",
          engine: "postgres",
        }}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId("ddl-approximate-banner")).toBeTruthy();
    });

    const banner = screen.getByTestId("ddl-approximate-banner");
    expect(banner.textContent).toMatch(
      /Synthesized from column metadata|DDL dựng gần đúng từ metadata cột/i
    );
  });

  it("UI-09: renders readable index columns without break-all and supports SQL definition display", async () => {
    vi.mocked(objectApi.listIndexes).mockResolvedValue([
      {
        name: "app_config_key_unique",
        columns: "key",
        is_unique: true,
        index_type: "btree",
        definition:
          "CREATE UNIQUE INDEX app_config_key_unique ON public.app_config USING btree (key)",
      },
    ]);

    const { container } = render(
      <IndexesShell
        object={{
          id: "obj-1",
          connId: "c1",
          type: "table",
          table: "app_config",
          label: "app_config",
          engine: "postgres",
        }}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("app_config_key_unique")).toBeTruthy();
    });

    expect(screen.getByText("key")).toBeTruthy();
    // The definition lives in the expandable row (one copy), not in the Columns cell.
    expect(screen.queryByText(/CREATE UNIQUE INDEX/)).toBeNull();
    fireEvent.click(screen.getByText("app_config_key_unique"));
    expect(container.textContent).toMatch(
      /CREATE UNIQUE INDEX app_config_key_unique ON public\.app_config USING btree \(key\)/
    );

    // Ensure break-all is never used on table cells
    const breakAllEls = container.querySelectorAll(".break-all");
    expect(breakAllEls.length).toBe(0);
  });
});
