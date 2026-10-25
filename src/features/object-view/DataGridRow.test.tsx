import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { DataGridRow, type GridRowHandlers, type GridRowLayout } from "./DataGridRow";

const layout: GridRowLayout = {
  pinnedCols: [],
  windowCols: ["id", "name"],
  columnsByName: new Map(),
  columnIndex: new Map([["id", 0], ["name", 1]]),
  primaryKey: "id",
  stickyLeftOffsets: new Map(),
  lastPinnedCol: null,
  columnColors: {},
  fkMap: new Map(),
  fkOptions: new Map(),
};

function makeHandlers(): GridRowHandlers {
  return { onCellClick: vi.fn(), onCellContextMenu: vi.fn(), onCheckboxClick: vi.fn(), onFkClick: vi.fn() };
}

function renderRow(overrides: Partial<React.ComponentProps<typeof DataGridRow>> = {}) {
  const handlers = makeHandlers();
  const utils = render(
    <table>
      <tbody>
        <DataGridRow
          index={3}
          row={[7, "alice"]}
          isNewRow={false}
          isDeleted={false}
          isRowSelected={false}
          selectedColumn={null}
          layout={layout}
          handlers={handlers}
          {...overrides}
        />
      </tbody>
    </table>
  );
  return { ...utils, handlers };
}

describe("DataGridRow", () => {
  it("renders checkbox, left spacer, the column window, then right spacer", () => {
    const { container } = renderRow();
    const cells = container.querySelectorAll("td");
    expect(cells).toHaveLength(5);
    expect(cells[1].getAttribute("aria-hidden")).toBe("true");
    expect(cells[3].textContent).toContain("alice");
    expect(cells[4].getAttribute("aria-hidden")).toBe("true");
  });

  it("renders pinned columns before the left spacer and only windowed unpinned columns after it", () => {
    const { container } = renderRow({
      layout: { ...layout, pinnedCols: ["name"], windowCols: ["id"], stickyLeftOffsets: new Map([["name", 36]]) },
    });
    const cells = container.querySelectorAll("td");
    expect(cells).toHaveLength(5);
    expect(cells[1].textContent).toContain("alice");
    expect((cells[1] as HTMLElement).style.position).toBe("sticky");
    expect(cells[2].getAttribute("aria-hidden")).toBe("true");
    expect(cells[3].textContent).toContain("7");
  });

  it("leaves column widths to the table colgroup instead of styling each cell", () => {
    const { container } = renderRow();
    const nameCell = container.querySelectorAll("td")[3] as HTMLElement;
    expect(nameCell.style.width).toBe("");
    expect(nameCell.getAttribute("style")).toBeNull();
  });

  it("passes row index, column and row to the handlers", () => {
    const { container, handlers } = renderRow();
    const nameCell = container.querySelectorAll("td")[3];
    fireEvent.click(nameCell);
    fireEvent.contextMenu(nameCell);
    fireEvent.click(container.querySelector("input[type=checkbox]")!);
    expect(handlers.onCellClick).toHaveBeenCalledWith(3, "name");
    expect(handlers.onCellContextMenu).toHaveBeenCalledWith(expect.anything(), 3, "name", [7, "alice"]);
    expect(handlers.onCheckboxClick).toHaveBeenCalledWith(expect.anything(), 3);
  });

  it("outlines only the selected column", () => {
    const { container } = renderRow({ selectedColumn: "name" });
    const cells = container.querySelectorAll("td");
    expect(cells[2].className).not.toContain("outline-accent");
    expect(cells[3].className).toContain("outline-accent");
  });
});
