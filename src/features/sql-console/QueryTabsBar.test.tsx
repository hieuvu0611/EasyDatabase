import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryTabsBar, type QueryTab } from "./QueryTabsBar";

const tabs: QueryTab[] = [
  { id: "1", title: "Query 1", query: "SELECT 1", isModified: true },
  { id: "2", title: "Query 2", query: "", isModified: false },
];

function setup() {
  const handlers = {
    onSelectTab: vi.fn(), onAddTab: vi.fn(), onCloseTabs: vi.fn(), onRenameTab: vi.fn(),
    onMoveTab: vi.fn(), onTogglePin: vi.fn(), onDuplicateTab: vi.fn(),
  };
  render(<QueryTabsBar tabs={tabs} activeTabId="1" {...handlers} />);
  return handlers;
}

describe("QueryTabsBar", () => {
  it("renames a tab on double-click + Enter", () => {
    const h = setup();
    fireEvent.doubleClick(screen.getByText("Query 2"));
    const input = screen.getByDisplayValue("Query 2");
    fireEvent.change(input, { target: { value: "Report" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(h.onRenameTab).toHaveBeenCalledWith("2", "Report");
  });

  it("closes a clean tab immediately on middle-click", () => {
    const h = setup();
    fireEvent(screen.getByText("Query 2"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(h.onCloseTabs).toHaveBeenCalledWith(["2"]);
  });

  it("asks before closing a tab with unsaved work", () => {
    const h = setup();
    fireEvent.contextMenu(screen.getByText("Query 1"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close all" }));
    expect(h.onCloseTabs).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Close anyway"));
    expect(h.onCloseTabs).toHaveBeenCalledWith(["1", "2"]);
  });

  it("asks before closing a modified query that was cleared", () => {
    const onCloseTabs = vi.fn();
    render(<QueryTabsBar tabs={[{ ...tabs[0], query: "" }, tabs[1]]} activeTabId="1"
      onSelectTab={vi.fn()} onAddTab={vi.fn()} onCloseTabs={onCloseTabs} onRenameTab={vi.fn()}
      onMoveTab={vi.fn()} onTogglePin={vi.fn()} onDuplicateTab={vi.fn()} />);
    fireEvent(screen.getByText("Query 1"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onCloseTabs).not.toHaveBeenCalled();
    expect(screen.getByText("Close tabs with unsaved queries?")).toBeInTheDocument();
  });
});
