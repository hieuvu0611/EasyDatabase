import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { OpenObject } from "../../stores/workspaceStore";

vi.mock("../export/ExportModal", () => ({
  ExportModal: (p: { tables: string[]; supportsSql: boolean; namespace?: string }) => (
    <div data-testid="export-modal">{`${p.tables.join(",")}|${p.supportsSql}|${p.namespace}`}</div>
  ),
}));
vi.mock("./ImportModal", () => ({ ImportModal: () => <div data-testid="import-modal" /> }));
vi.mock("./MockDataModal", () => ({ MockDataModal: () => <div data-testid="mock-modal" /> }));

import { ObjectMenu } from "./ObjectMenu";

const pg: OpenObject = { id: "c1:users", connId: "c1", table: "users", label: "users", engine: "postgres", database: "public" };

function openMenuItem(name: RegExp) {
  fireEvent.click(screen.getByRole("button", { name: /Actions/ }));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

describe("ObjectMenu", () => {
  it("opens the export modal for the current table with SQL enabled on postgres", () => {
    render(<ObjectMenu object={pg} />);
    openMenuItem(/Export/);
    expect(screen.getByTestId("export-modal").textContent).toBe("users|true|public");
  });

  it("disables SQL export for mongodb", () => {
    render(<ObjectMenu object={{ ...pg, engine: "mongodb" }} />);
    openMenuItem(/Export/);
    expect(screen.getByTestId("export-modal").textContent).toContain("|false|");
  });

  it("opens import and mock modals", () => {
    render(<ObjectMenu object={pg} />);
    openMenuItem(/Import/);
    expect(screen.getByTestId("import-modal")).toBeTruthy();
    openMenuItem(/Mock/);
    expect(screen.getByTestId("mock-modal")).toBeTruthy();
  });

  it("hides mock data for redis, which cannot bulk-insert", () => {
    render(<ObjectMenu object={{ ...pg, engine: "redis", database: "0" }} />);
    fireEvent.click(screen.getByRole("button", { name: /Actions/ }));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(["Export…", "Import Data"]);
  });

  it("appends view-specific entries after the table actions", () => {
    const onSelect = vi.fn();
    render(<ObjectMenu object={pg} extraItems={[{ label: "Columns", onSelect }]} />);
    fireEvent.click(screen.getByRole("button", { name: /Actions/ }));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual([
      "Export…",
      "Import Data",
      "Generate Mock Data...",
      "Columns",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Columns" }));
    expect(onSelect).toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows only the table actions without extra entries", () => {
    render(<ObjectMenu object={pg} />);
    fireEvent.click(screen.getByRole("button", { name: /Actions/ }));
    expect(screen.getAllByRole("menuitem")).toHaveLength(3);
  });
});
