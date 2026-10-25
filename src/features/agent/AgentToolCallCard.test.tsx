// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { AgentToolCallCard } from "./AgentToolCallCard";
import type { AgentToolCall } from "./agentTypes";
import * as changeSets from "./agentChangeSets";

const target = (environment: "development" | "production") => ({
  connId: "c1", dbType: "postgres" as const, database: "orders", schema: null,
  environment, connName: "Orders DB",
});
const write: AgentToolCall = {
  id: "w1", name: "execute_write_query", status: "pending_approval",
  arguments: { sql: "DELETE FROM users" },
  target: target("development"),
};
const prodWrite: AgentToolCall = { ...write, target: target("production") };

describe("AgentToolCallCard approval", () => {
  afterEach(() => cleanup());

  it("approves a write straight away outside production", () => {
    const onApprove = vi.fn();
    render(<AgentToolCallCard call={write} onApprove={onApprove} />);
    fireEvent.click(screen.getByTestId("agent-tool-approve-w1"));
    expect(onApprove).toHaveBeenCalledWith("w1");
  });

  it("asks for confirmation before approving a write on production", () => {
    const onApprove = vi.fn();
    render(<AgentToolCallCard call={prodWrite} onApprove={onApprove} />);
    fireEvent.click(screen.getByTestId("agent-tool-approve-w1"));
    expect(onApprove).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("requires typing the connection name before a production write is approved", () => {
    const onApprove = vi.fn();
    render(<AgentToolCallCard call={prodWrite} onApprove={onApprove} />);
    fireEvent.click(screen.getByTestId("agent-tool-approve-w1"));
    const dialog = screen.getByRole("alertdialog");
    const confirmBtn = () => within(dialog).getByRole("button", { name: /Run write/ });
    expect(confirmBtn().getAttribute("aria-disabled") ?? String((confirmBtn() as HTMLButtonElement).disabled)).toBe("true");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Orders DB" } });
    fireEvent.click(confirmBtn());
    expect(onApprove).toHaveBeenCalledWith("w1");
  });

  it("shows the target the call was proposed for", () => {
    render(<AgentToolCallCard call={prodWrite} onApprove={vi.fn()} />);
    const label = screen.getByTestId("agent-tool-target-w1");
    expect(label.textContent).toContain("Orders DB");
  });

  it("never uses the accent button for a write approval", () => {
    render(<AgentToolCallCard call={write} onApprove={vi.fn()} />);
    expect(screen.getByTestId("agent-tool-approve-w1").className).toContain("ed-btn-destructive-primary");
  });

  it("shows the previewed diff on a pending apply and a notice when the preview is gone", () => {
    const apply: AgentToolCall = {
      id: "a1", name: "apply_row_changes", status: "pending_approval",
      arguments: { token: "tok-9" }, target: target("development"),
    };
    vi.spyOn(changeSets, "getChangeSetPreview").mockReturnValue({
      token: "tok-9", table: "orders", pk_column: "id",
      rows: [{ pk_value: 1, before: { status: "late" }, after: { status: "ok" } }],
      unchanged_pks: [], missing_pks: [],
    });
    const { unmount } = render(<AgentToolCallCard call={apply} onApprove={vi.fn()} />);
    expect(screen.getByTestId("agent-change-preview-a1").textContent).toContain("1 row(s) in orders will change");
    unmount();

    vi.spyOn(changeSets, "getChangeSetPreview").mockReturnValue(null);
    render(<AgentToolCallCard call={apply} onApprove={vi.fn()} />);
    expect(screen.getByTestId("agent-change-preview-missing-a1")).toBeTruthy();
  });

  it("asks for the connection name before approving a production row change", () => {
    const apply: AgentToolCall = {
      id: "a2", name: "apply_row_changes", status: "pending_approval",
      arguments: { token: "t" }, target: target("production"),
    };
    const onApprove = vi.fn();
    render(<AgentToolCallCard call={apply} onApprove={onApprove} />);
    fireEvent.click(screen.getByTestId("agent-tool-approve-a2"));
    expect(onApprove).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });
});
