import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  ResultsTable,
  DEFAULT_COL_WIDTH,
  MIN_COL_WIDTH,
  MAX_COL_WIDTH,
} from "./ResultsTable";
import type { QueryResult } from "../../shared/types";

const mockResult: QueryResult = {
  columns: ["id", "username", "bio"],
  rows: [
    [1, "alice", "Developer"],
    [2, "bob", "Designer"],
    [3, "charlie", "A very long bio that exceeds eighty characters so that the cell truncate and expand button will be rendered properly in the UI"],
    [4, "david", null],
  ],
  rows_affected: null,
  execution_log: [],
};

describe("ResultsTable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders each duplicate-named column by position", () => {
    render(
      <ResultsTable
        result={{
          columns: ["id", "id"],
          rows: [["left-val", "right-val"]],
          rows_affected: null,
          execution_log: [],
        }}
      />
    );
    expect(screen.getByText("left-val")).toBeInTheDocument();
    expect(screen.getByText("right-val")).toBeInTheDocument();
  });

  it("renders table columns and rows", () => {
    render(<ResultsTable result={mockResult} />);

    expect(screen.getByText("id")).toBeInTheDocument();
    expect(screen.getByText("username")).toBeInTheDocument();
    expect(screen.getByText("bio")).toBeInTheDocument();

    expect(screen.getByText("alice")).toBeInTheDocument();
    expect(screen.getByText("bob")).toBeInTheDocument();
    expect(screen.getByText("Developer")).toBeInTheDocument();
    expect(screen.getByText("∅")).toBeInTheDocument(); // null value rendered as ∅
  });

  it("renders column resizer handle with tooltip for each column", () => {
    const { container } = render(<ResultsTable result={mockResult} />);
    const resizers = container.querySelectorAll(".cursor-col-resize");

    expect(resizers.length).toBe(mockResult.columns.length);
    resizers.forEach((resizer) => {
      expect(resizer).toHaveAttribute(
        "title",
        "Drag to resize, double-click to reset"
      );
    });
  });

  it("resizes column width on drag and commits on mouseup", () => {
    const { container } = render(<ResultsTable result={mockResult} />);
    const colElements = container.querySelectorAll("col");
    const idCol = colElements[0];

    expect(idCol).toHaveStyle({ width: `${DEFAULT_COL_WIDTH}px` });

    const firstResizer = container.querySelectorAll(".cursor-col-resize")[0];

    // Drag start at x=100
    fireEvent.mouseDown(firstResizer, { clientX: 100 });

    // Drag move to x=220 (diff +120px)
    fireEvent.mouseMove(window, { clientX: 220 });

    // During drag, style is updated on DOM directly
    expect(idCol.style.width).toBe(`${DEFAULT_COL_WIDTH + 120}px`);

    // Mouse up commits to state
    fireEvent.mouseUp(window);

    expect(idCol.style.width).toBe(`${DEFAULT_COL_WIDTH + 120}px`);
  });

  it("enforces MIN_COL_WIDTH and MAX_COL_WIDTH when dragging", () => {
    const { container } = render(<ResultsTable result={mockResult} />);
    const colElements = container.querySelectorAll("col");
    const idCol = colElements[0];
    const firstResizer = container.querySelectorAll(".cursor-col-resize")[0];

    // Drag far to the left (diff -500px)
    fireEvent.mouseDown(firstResizer, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 0 });
    fireEvent.mouseUp(window);

    expect(idCol.style.width).toBe(`${MIN_COL_WIDTH}px`);

    // Drag far to the right (diff +2000px)
    fireEvent.mouseDown(firstResizer, { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 2100 });
    fireEvent.mouseUp(window);

    expect(idCol.style.width).toBe(`${MAX_COL_WIDTH}px`);
  });

  it("resets column width to default on double-click", () => {
    const { container } = render(<ResultsTable result={mockResult} />);
    const colElements = container.querySelectorAll("col");
    const idCol = colElements[0];
    const firstResizer = container.querySelectorAll(".cursor-col-resize")[0];

    // Resize first
    fireEvent.mouseDown(firstResizer, { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 300 });
    fireEvent.mouseUp(window);
    expect(idCol.style.width).toBe(`${DEFAULT_COL_WIDTH + 200}px`);

    // Double click to reset
    fireEvent.doubleClick(firstResizer);
    expect(idCol.style.width).toBe(`${DEFAULT_COL_WIDTH}px`);
  });

  it("shows maximize button and opens CellExpandModal for long cell content", () => {
    render(<ResultsTable result={mockResult} />);

    const expandBtn = screen.getByLabelText("View full value");
    expect(expandBtn).toBeInTheDocument();

    fireEvent.click(expandBtn);
    // Modal opens with the column name and full value in <pre>
    expect(screen.getAllByText("bio").length).toBeGreaterThanOrEqual(2);
    const pre = document.body.querySelector("pre");
    expect(pre).toHaveTextContent("A very long bio that exceeds eighty characters");
  });

  it("paginates rows correctly when page size changes or navigation is clicked", () => {
    const manyRows: unknown[][] = Array.from({ length: 120 }, (_, idx) => [
      idx + 1,
      `user_${idx + 1}`,
      `bio_${idx + 1}`,
    ]);

    const bigResult: QueryResult = {
      columns: ["id", "username", "bio"],
      rows: manyRows,
      rows_affected: null,
      execution_log: [],
    };

    render(<ResultsTable result={bigResult} />);

    // Default pageSize is 100, page 1 renders the initial virtualized window starting at user_1
    expect(screen.getByText("user_1")).toBeInTheDocument();
    expect(screen.queryByText("user_101")).not.toBeInTheDocument();

    // Click Next -> page 2 (rows 101..120, 20 rows fit within the initial virtualized window)
    const nextBtn = screen.getByRole("button", { name: "Next page" });
    fireEvent.click(nextBtn);

    expect(screen.queryByText("user_1")).not.toBeInTheDocument();
    expect(screen.getByText("user_101")).toBeInTheDocument();
    expect(screen.getByText("user_120")).toBeInTheDocument();
  });

  it("virtualizes both rows and columns for large result sets (500 rows x 100 columns)", () => {
    const columns = Array.from({ length: 100 }, (_, c) => `col_${c + 1}`);
    const rows: unknown[][] = Array.from({ length: 500 }, (_, r) =>
      Array.from({ length: 100 }, (__, c) => `val_${r + 1}_${c + 1}`)
    );

    const hugeResult: QueryResult = {
      columns,
      rows,
      rows_affected: null,
      execution_log: [],
    };

    const { container } = render(<ResultsTable result={hugeResult} />);
    const renderedRows = container.querySelectorAll("tbody tr[data-index]");
    const renderedCells = container.querySelectorAll("tbody td");
    const renderedHeaders = container.querySelectorAll("thead th");

    // Instead of mounting 100x100 = 10,000 (or 500x100 = 50,000) cells, only a small window is mounted
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThanOrEqual(35);
    expect(renderedHeaders.length).toBeLessThan(20);
    expect(renderedCells.length).toBeLessThan(500);
    expect(screen.getByText("val_1_1")).toBeInTheDocument();
    expect(screen.queryByText("val_1_100")).not.toBeInTheDocument();
  });
});
