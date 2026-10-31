import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ExplorerConnectionNode } from "./ExplorerConnectionNode";
import type { ExplorerActions, ExplorerNodeState } from "./explorerTypes";
import type { ConnectionConfig } from "../../shared/types";

const REDIS: ConnectionConfig = {
  id: "r1", name: "Cache", db_type: "redis", host: "localhost", port: 6379,
  database: "", username: "", password: "", connection_string: "",
};

const actions = new Proxy({}, { get: () => vi.fn() }) as unknown as ExplorerActions;

function renderNode(truncated: boolean) {
  const state: ExplorerNodeState = {
    isActive: true,
    isOpen: true,
    isBusy: false,
    isLoadingChildren: false,
    databases: ["0"],
    tables: { "r1:0": [{ name: "a" }, { name: "b" }] },
    truncatedKeys: truncated ? new Set(["r1:0"]) : new Set(),
    openDbs: new Set(["r1:0"]),
    dbBusy: null,
    activeObjectId: null,
  };
  render(<ExplorerConnectionNode conn={REDIS} baseDepth={0} state={state} actions={actions} onDismissError={vi.fn()} />);
}

describe("ExplorerConnectionNode", () => {
  it("says when the key list was capped", () => {
    renderNode(true);
    expect(screen.getByText("a")).toBeInTheDocument();
    expect(screen.getByText(/Showing the first 2 only; more exist/)).toBeInTheDocument();
  });

  it("shows no notice for a complete list", () => {
    renderNode(false);
    expect(screen.getByText("b")).toBeInTheDocument();
    expect(screen.queryByText(/more exist/)).not.toBeInTheDocument();
  });
});
