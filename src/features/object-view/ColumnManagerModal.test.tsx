import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, createEvent } from "@testing-library/react";
import { ColumnManagerModal } from "./ColumnManagerModal";
import type { ColumnInfo, ForeignKeyInfo } from "../../shared/types";

describe("ColumnManagerModal", () => {
  const columns: ColumnInfo[] = [
    { name: "id", data_type: "int4", is_pk: true, is_nullable: false },
    { name: "username", data_type: "varchar", is_pk: false, is_nullable: false },
    { name: "department_id", data_type: "int4", is_pk: false, is_nullable: true },
    { name: "created_at", data_type: "timestamp", is_pk: false, is_nullable: false },
  ] as ColumnInfo[];

  const foreignKeys: ForeignKeyInfo[] = [
    { constraint_name: "fk_dept", columns: "department_id", referenced_table: "departments", referenced_columns: "id" },
  ] as ForeignKeyInfo[];

  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
    connId: "conn-1",
    table: "users",
    columns,
    orderedColumns: ["id", "username", "department_id", "created_at"],
    hiddenColumns: new Set(["created_at"]),
    primaryKey: "id",
    foreignKeys,
    pinnedColumns: ["id"],
    columnColors: { username: "blue" },
    onSaveOrder: vi.fn(),
    onToggleColumn: vi.fn(),
    onTogglePin: vi.fn(),
    onSetColor: vi.fn(),
    onShowAll: vi.fn(),
    onHideAll: vi.fn(),
    onResetOrder: vi.fn(),
  };

  it("does not render when isOpen is false", () => {
    const { container } = render(<ColumnManagerModal {...defaultProps} isOpen={false} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders one list with all columns, PK/FK badges, types and a single count", () => {
    render(<ColumnManagerModal {...defaultProps} />);
    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByText("PK")).toBeDefined();
    expect(screen.getByText("FK")).toBeDefined();
    expect(screen.getAllByText("int4").length).toBe(2);
    expect(screen.getByText("3 of 4 columns shown")).toBeDefined();
  });

  it("filters the list by search query", () => {
    render(<ColumnManagerModal {...defaultProps} />);
    fireEvent.change(screen.getByPlaceholderText(/search columns/i), { target: { value: "user" } });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("username")).toBeDefined();
  });

  it("toggles visibility from the row checkbox", () => {
    const onToggleColumn = vi.fn();
    render(<ColumnManagerModal {...defaultProps} onToggleColumn={onToggleColumn} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "created_at" }));
    expect(onToggleColumn).toHaveBeenCalledWith("created_at");
    fireEvent.click(screen.getByRole("checkbox", { name: "id" }));
    expect(onToggleColumn).toHaveBeenCalledWith("id");
  });

  it("unpins a pinned column from the row menu", () => {
    const onTogglePin = vi.fn();
    render(<ColumnManagerModal {...defaultProps} onTogglePin={onTogglePin} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Column actions" })[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: /unpin column/i }));
    expect(onTogglePin).toHaveBeenCalledWith("id");
  });

  it("sets a column colour from the row menu", () => {
    const onSetColor = vi.fn();
    render(<ColumnManagerModal {...defaultProps} onSetColor={onSetColor} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Column actions" })[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Blue" }));
    expect(onSetColor).toHaveBeenCalledWith("id", "blue");
  });

  it("triggers onShowAll and onHideAll", () => {
    const onShowAll = vi.fn();
    const onHideAll = vi.fn();
    render(<ColumnManagerModal {...defaultProps} onShowAll={onShowAll} onHideAll={onHideAll} />);
    fireEvent.click(screen.getByRole("button", { name: /show all/i }));
    expect(onShowAll).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /hide all/i }));
    expect(onHideAll).toHaveBeenCalled();
  });

  it("reorders by dragging a handle onto another row", () => {
    const onSaveOrder = vi.fn();
    render(<ColumnManagerModal {...defaultProps} onSaveOrder={onSaveOrder} />);
    const store: Record<string, string> = {};
    const dataTransfer = {
      setData: (k: string, v: string) => { store[k] = v; },
      getData: (k: string) => store[k] ?? "",
      effectAllowed: "", dropEffect: "",
    };
    fireEvent.dragStart(screen.getByTestId("colmgr-handle-id"), { dataTransfer });
    const drop = createEvent.drop(screen.getByTestId("colmgr-row-department_id"), { dataTransfer });
    fireEvent(screen.getByTestId("colmgr-row-department_id"), drop);
    expect(onSaveOrder).toHaveBeenCalledWith(["username", "department_id", "id", "created_at"]);
  });

  it("calls onResetOrder and onClose from the footer", () => {
    const onResetOrder = vi.fn();
    const onClose = vi.fn();
    render(<ColumnManagerModal {...defaultProps} onResetOrder={onResetOrder} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: /reset to default/i }));
    expect(onResetOrder).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });
});
