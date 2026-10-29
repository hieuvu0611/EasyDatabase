import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as schemaApi from "../explorer/schemaApi";
import { useConsoleAi } from "./useConsoleAi";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("Analyze Plan", () => {
  it.each([false, true])("uses the validated explain command (mysql=%s)", async (isMysql) => {
    const explain = vi.spyOn(schemaApi, "explainQuery").mockResolvedValue({
      columns: ["plan"], rows: [[JSON.stringify([{ Plan: { "Node Type": "Result" } }])]],
      rows_affected: 0, execution_time_ms: 0,
    });
    const { result, unmount } = renderHook(() => useConsoleAi({
      connId: "connection", namespace: "schema", scopeId: "console", viewRef: { current: null },
      error: "", isMysql, tables: [], getQueryToRun: () => "DELETE FROM users",
      loadSqlIntoEditor: vi.fn(), clearError: vi.fn(),
    }));
    await act(async () => { await result.current.handleAnalyzePlan(); });
    expect(explain).toHaveBeenCalledWith("connection", "DELETE FROM users", !isMysql, "schema");
    unmount();
    explain.mockRestore();
  });

  it("surfaces a rejected write plan", async () => {
    vi.spyOn(schemaApi, "explainQuery").mockRejectedValueOnce("Analyze Plan supports read-only statements only.");
    const { result } = renderHook(() => useConsoleAi({
      connId: "connection", scopeId: "console", viewRef: { current: null }, error: "", isMysql: false,
      tables: [], getQueryToRun: () => "DELETE FROM users", loadSqlIntoEditor: vi.fn(), clearError: vi.fn(),
    }));
    await act(async () => { await result.current.handleAnalyzePlan(); });
    expect(result.current.explainError).toBe("Analyze Plan supports read-only statements only.");
  });
});
