// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { McpApprovalDialog } from "./McpApprovalDialog";
import { listMcpApprovals, resolveMcpApproval } from "./mcpApprovalApi";

const mocks = vi.hoisted(() => ({ toast: vi.fn(), t: (key: string) => key }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("./mcpApprovalApi", () => ({ listMcpApprovals: vi.fn(), resolveMcpApproval: vi.fn() }));
vi.mock("../../hooks/useTranslation", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("../../shared/ds/Toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

describe("MCP approval dialog", () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

  it.each([[true, "mcpApprove"], [false, "mcpReject"]] as const)("sends decision %s for the displayed request", async (decision, label) => {
    vi.mocked(listMcpApprovals).mockResolvedValue([{ id: "request-1", tool: "delete_row", connection_name: "Orders", engine: "postgres", arguments: { conn_id: "c1", table: "users", pk_value: 7 } }]);
    vi.mocked(resolveMcpApproval).mockResolvedValue();
    render(<McpApprovalDialog />);
    expect(await screen.findByText("delete_row")).toBeTruthy();
    expect(screen.getByText("Orders")).toBeTruthy();
    expect(document.querySelector("code")?.textContent).toContain('"pk_value": 7');
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(resolveMcpApproval).toHaveBeenCalledWith("request-1", decision));
  });

  it("closes the current dialog before showing another request when it expires", async () => {
    vi.useFakeTimers();
    const first = { id: "a", tool: "delete_row", connection_name: "First", engine: "postgres", arguments: {} };
    const second = { id: "b", tool: "run_query", connection_name: "Second", engine: "postgres", arguments: {} };
    vi.mocked(listMcpApprovals).mockResolvedValueOnce([first, second]).mockResolvedValue([second]);
    render(<McpApprovalDialog />);
    await act(async () => {});
    expect(screen.getByText("First")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(resolveMcpApproval).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText("Second")).toBeTruthy();
  });

  it("labels an approval that has no connection target", async () => {
    vi.mocked(listMcpApprovals).mockResolvedValue([{ id: "global", tool: "list_saved_queries", connection_name: "", engine: "", arguments: {} }]);
    render(<McpApprovalDialog />);
    expect(await screen.findByText("mcpApprovalGlobal")).toBeTruthy();
  });
});
