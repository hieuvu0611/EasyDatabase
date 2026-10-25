import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { PanelPager } from "./DataGridFooter";

const base = { page: 0, pageSize: 100, total: 250, shownRows: 100, onPageChange: vi.fn(), onPageSizeChange: vi.fn() };

describe("PanelPager", () => {
  it("shows the row range and total once, in the footer", () => {
    render(<PanelPager {...base} />);
    expect(screen.getByText("1–100")).toBeTruthy();
    expect(screen.getByText("250")).toBeTruthy();
  });

  it("maps the 0-based page to the 1-based pager when going next", () => {
    const onPageChange = vi.fn();
    render(<PanelPager {...base} onPageChange={onPageChange} />);
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    expect(onPageChange).toHaveBeenCalledWith(1);
  });

  it("disables next on the last page", () => {
    render(<PanelPager {...base} page={2} shownRows={50} />);
    expect((screen.getByRole("button", { name: /next page/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});
