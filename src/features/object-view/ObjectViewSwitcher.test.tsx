import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ObjectViewSwitcher } from "./ObjectViewSwitcher";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";

const obj: OpenObject = { id: "c1:users", connId: "c1", table: "users", label: "users", engine: "postgres" };

describe("ObjectViewSwitcher", () => {
  beforeEach(() => useWorkspaceStore.setState({ objectViews: new Map() }));

  const openList = () => fireEvent.click(screen.getByRole("combobox"));

  it("lists all six views with Table selected by default", () => {
    render(<ObjectViewSwitcher object={obj} />);
    expect(screen.getByRole("combobox").textContent).toContain("Table");
    openList();
    expect(screen.getAllByRole("option")).toHaveLength(6);
  });

  it("shows an icon on the trigger and on every option", () => {
    render(<ObjectViewSwitcher object={obj} />);
    expect(screen.getByRole("combobox").querySelector("svg")).toBeTruthy();
    openList();
    screen.getAllByRole("option").forEach((o) => expect(o.querySelector("svg")).toBeTruthy());
  });

  it("switches the object's view from the list", () => {
    render(<ObjectViewSwitcher object={obj} />);
    openList();
    fireEvent.click(screen.getByRole("option", { name: /Indexes/ }));
    expect(useWorkspaceStore.getState().objectViews.get(obj.id)).toBe("indexes");
  });

  it("hides DDL for MongoDB", () => {
    render(<ObjectViewSwitcher object={{ ...obj, engine: "mongodb" }} />);
    openList();
    expect(screen.getAllByRole("option")).toHaveLength(5);
  });
});
