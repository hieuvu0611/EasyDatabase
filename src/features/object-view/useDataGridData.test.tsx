import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "./objectApi";
import { useDataGridData } from "./useDataGridData";

describe("table metadata loading", () => {
  afterEach(() => vi.restoreAllMocks());

  it("loads columns without waiting for the count and preserves a newer filtered count", async () => {
    let finishCount!: (count: number) => void;
    vi.spyOn(api, "countRows").mockReturnValue(new Promise((resolve) => { finishCount = resolve; }));
    vi.spyOn(api, "describeTable").mockResolvedValue([{ name: "id", data_type: "int", nullable: false, is_pk: true }]);
    vi.spyOn(api, "listForeignKeys").mockResolvedValue([]);
    vi.spyOn(api, "runQuery").mockImplementation(async (_id, sql) => sql.includes("COUNT(*)")
      ? { columns: ["count"], rows: [[1]], rows_affected: null }
      : { columns: ["id"], rows: [[1]], rows_affected: null });

    const { result } = renderHook(() => useDataGridData({
      id: "performance-test", kind: "table", connId: "test", engine: "postgres",
      database: "public", table: "items", title: "items",
    }));

    await waitFor(() => expect(result.current.primaryKey).toBe("id"));
    expect(result.current.totalRows).toBeNull();
    act(() => result.current.handleApplyFilter("id = 1"));
    await waitFor(() => expect(result.current.totalRows).toBe(1));
    await act(async () => { finishCount(100000); });
    expect(result.current.totalRows).toBe(1);
  });
});
