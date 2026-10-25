import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { SchemaViewFrame } from "./SchemaViewFrame";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";

const obj: OpenObject = { id: "c1:users", connId: "c1", table: "users", label: "users", engine: "postgres" };

describe("SchemaViewFrame", () => {
  beforeEach(() => useWorkspaceStore.setState({ objectViews: new Map([[obj.id, "indexes"]]), dataVersions: new Map() }));

  it("keeps the view picker and menu around any body, including error states", () => {
    render(<SchemaViewFrame object={obj}><div>boom</div></SchemaViewFrame>);
    expect(screen.getByRole("combobox")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Actions" })).toBeTruthy();
    expect(screen.getByText("boom")).toBeTruthy();
  });

  it("refresh bumps the object's data version", () => {
    render(<SchemaViewFrame object={obj}><div /></SchemaViewFrame>);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(useWorkspaceStore.getState().dataVersions.get(obj.id)).toBe(1);
  });
});
