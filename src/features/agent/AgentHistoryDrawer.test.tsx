import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AgentHistoryDrawer } from "./AgentHistoryDrawer";
import { useAgentStore } from "./agentStore";
import type { AgentThread } from "./agentTypes";

const alpha: AgentThread = { id: "alpha", title: "Alpha conversation", messages: [], createdAt: 1, updatedAt: 1 };
const beta: AgentThread = { ...alpha, id: "beta", title: "Beta conversation" };

function HistoryHarness() {
  const [open, setOpen] = useState(true);
  const state = useAgentStore();
  return open ? <AgentHistoryDrawer
    threads={state.threads} activeThreadId={state.activeThreadId}
    onSelect={state.selectThread} onDelete={state.deleteThread}
    onNew={() => state.createThread()} onClose={() => setOpen(false)}
  /> : null;
}

function askToDeleteAlpha() {
  fireEvent.contextMenu(screen.getByRole("option", { name: /Alpha conversation/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Delete thread|Xóa cuộc trò chuyện/ }));
  return screen.getByRole("alertdialog");
}

describe("conversation deletion", () => {
  beforeEach(() => {
    useAgentStore.setState({ threads: [alpha, beta], activeThreadId: beta.id, sending: false, error: null });
  });

  it("keeps history open and presents a focused confirmation without selecting the row", () => {
    render(<HistoryHarness />);
    const dialog = askToDeleteAlpha();
    expect(screen.getByTestId("agent-history-drawer")).toBeTruthy();
    expect(useAgentStore.getState().activeThreadId).toBe(beta.id);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(dialog.closest(".is-inline")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: /^Cancel$|^Hủy$/ }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(useAgentStore.getState().threads).toHaveLength(2);
  });

  it("deletes only the confirmed conversation and persists its removal", () => {
    render(<HistoryHarness />);
    const dialog = askToDeleteAlpha();
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete thread|Xóa cuộc trò chuyện/ }));
    expect(screen.queryByRole("option", { name: /Alpha conversation/ })).toBeNull();
    expect(useAgentStore.getState().threads.map((t) => t.id)).toEqual([beta.id]);
    const persisted = JSON.parse(localStorage.getItem("easydatabase:agent-chat") ?? "{}");
    expect(persisted.state.threads.map((t: AgentThread) => t.id)).toEqual([beta.id]);
  });

  it("offers a visible delete button and creates a fresh chat when deleting the last one", () => {
    useAgentStore.setState({ threads: [alpha], activeThreadId: alpha.id });
    render(<HistoryHarness />);
    fireEvent.click(screen.getByRole("button", { name: /Delete thread: Alpha|Xóa cuộc trò chuyện: Alpha/ }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /Delete thread|Xóa cuộc trò chuyện/ }));
    const state = useAgentStore.getState();
    expect(state.threads).toHaveLength(1);
    expect(state.threads[0].id).not.toBe(alpha.id);
    expect(state.activeThreadId).toBe(state.threads[0].id);
    expect(state.threads[0].messages).toEqual([]);
  });

  it("does not select a conversation when using its keyboard context menu", () => {
    render(<HistoryHarness />);
    fireEvent.keyDown(screen.getByRole("option", { name: /Alpha conversation/ }), { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "End" });
    fireEvent.keyDown(menu, { key: "Enter" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(useAgentStore.getState().activeThreadId).toBe(beta.id);
  });
});
