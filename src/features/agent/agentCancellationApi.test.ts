import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

import { cancelAgentChatMessage, sendAgentChatMessage } from "./agentApi";

describe("agent cancellation transport", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.listen.mockResolvedValue(mocks.unlisten);
  });

  it("listens before invoking, filters request IDs and removes the listener", async () => {
    let ready: (event: { payload: string }) => void = () => {};
    mocks.listen.mockImplementation(async (_name, handler) => { ready = handler; return mocks.unlisten; });
    mocks.invoke.mockImplementation(async () => {
      ready({ payload: "other" });
      ready({ payload: "current" });
      return { content: "ok" };
    });
    const onReady = vi.fn();
    await sendAgentChatMessage({ messages: [] }, "current", onReady);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(mocks.listen.mock.invocationCallOrder[0]).toBeLessThan(mocks.invoke.mock.invocationCallOrder[0]);
    expect(mocks.invoke).toHaveBeenCalledWith("agent_chat", expect.objectContaining({ requestId: "current" }));
    expect(mocks.unlisten).toHaveBeenCalledOnce();
  });

  it("removes the listener on error and targets the selected request on stop", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("failed")).mockResolvedValueOnce(undefined);
    await expect(sendAgentChatMessage({ messages: [] }, "current", vi.fn())).rejects.toThrow("failed");
    expect(mocks.unlisten).toHaveBeenCalledOnce();
    await cancelAgentChatMessage("current");
    expect(mocks.invoke).toHaveBeenLastCalledWith("cancel_agent_chat", { requestId: "current" });
  });
});
