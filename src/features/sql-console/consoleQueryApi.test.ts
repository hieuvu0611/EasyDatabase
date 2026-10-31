import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

import { cancelConsoleQuery, runConsoleQuery } from "./consoleQueryApi";

describe("console query cancellation transport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listen.mockResolvedValue(mocks.unlisten);
  });

  it("registers the listener first, filters request IDs, and releases it on completion", async () => {
    let ready: (event: { payload: { request_id: string; cooperative: boolean } }) => void = () => {};
    mocks.listen.mockImplementation(async (name, handler) => { if (name === "console-query-ready") ready = handler; return mocks.unlisten; });
    mocks.invoke.mockImplementation(async () => {
      ready({ payload: { request_id: "other", cooperative: false } });
      ready({ payload: { request_id: "current", cooperative: true } });
      return { columns: [], rows: [] };
    });
    const onReady = vi.fn();
    await runConsoleQuery("connection", "SELECT 1", undefined, "current", false, onReady, vi.fn());
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledWith(true);
    expect(mocks.listen.mock.invocationCallOrder[0]).toBeLessThan(mocks.invoke.mock.invocationCallOrder[0]);
    expect(mocks.unlisten).toHaveBeenCalledTimes(2);
  });

  it("releases the listener after a query error and sends the target ID when stopping", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("query failed")).mockResolvedValueOnce(undefined);
    await expect(runConsoleQuery("connection", "bad", undefined, "current", false, vi.fn(), vi.fn())).rejects.toThrow("query failed");
    expect(mocks.unlisten).toHaveBeenCalledTimes(2);
    await cancelConsoleQuery("current");
    expect(mocks.invoke).toHaveBeenLastCalledWith("cancel_console_query", { requestId: "current" });
  });

  it("only reports cancellation failures belonging to the active request", async () => {
    let report: (event: { payload: { request_id: string; message: string } }) => void = () => {};
    mocks.listen.mockImplementation(async (name, handler) => {
      if (name === "console-query-cancel-error") report = handler;
      return mocks.unlisten;
    });
    mocks.invoke.mockImplementation(async () => {
      report({ payload: { request_id: "other", message: "ignored" } });
      report({ payload: { request_id: "current", message: "retry" } });
      return { columns: [], rows: [] };
    });
    const onCancelError = vi.fn();
    await runConsoleQuery("connection", "SELECT 1", undefined, "current", true, vi.fn(), onCancelError);
    expect(mocks.invoke).toHaveBeenCalledWith("run_console_query", expect.objectContaining({ readOnly: true }));
    expect(onCancelError).toHaveBeenCalledOnce();
    expect(onCancelError).toHaveBeenCalledWith("retry");
  });
});
