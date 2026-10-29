// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { McpApprovalDialog } from "./McpApprovalDialog";
import { listMcpApprovals, resolveMcpApproval } from "./mcpApprovalApi";

const mocks = vi.hoisted(() => ({ toast: vi.fn(), t: (key: string) => key }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("./mcpApprovalApi", () => ({ listMcpApprovals: vi.fn(), resolveMcpApproval: vi.fn() }));
vi.mock("../../hooks/useTranslation", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("../../shared/ui/Toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

describe("MCP approval dialog", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it.each([[true, "mcpApprove"], [false, "mcpReject"]] as const)("sends decision %s for the displayed request", async (decision, label) => {
    vi.mocked(listMcpApprovals).mockResolvedValue([{ id: "request-1", tool: "delete_row", connection_name: "Orders", engine: "postgres", arguments: { conn_id: "c1", table: "users", pk_value: 7 } }]);
    vi.mocked(resolveMcpApproval).mockResolvedValue();
    render(<McpApprovalDialog />);
    expect(await screen.findByText("delete_row")).toBeTruthy();
    expect(screen.getByText("Orders")).toBeTruthy();
    expect(screen.getByText(/"pk_value": 7/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(resolveMcpApproval).toHaveBeenCalledWith("request-1", decision));
  });
});
