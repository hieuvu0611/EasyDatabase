import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useConnectionStore } from "../connection/connectionStore";
import { ToastProvider } from "../../shared/ui/Toast";
import { useCatalogStore, type CatalogSnapshot } from "./catalogStore";
import { usePaletteItems } from "./usePaletteItems";

vi.mock("../saved-queries/savedQueriesApi", () => ({
  listSavedQueries: vi.fn(async () => []),
}));

const connections = [
  { id: "one", name: "First database", db_type: "postgres" },
  { id: "two", name: "Second database", db_type: "postgres" },
] as const;

function ready(name: string): CatalogSnapshot {
  return {
    status: "ready", fetchedAt: Date.now(), error: null,
    entries: [{ name, namespace: "public", kind: "table", columns: ["id"] }],
  };
}

const openSettings = vi.fn();
const column = (items: ReturnType<typeof usePaletteItems>["items"], connId: string) =>
  items.find((item) => item.id.startsWith(`column:${connId}:`));

describe("usePaletteItems", () => {
  beforeEach(() => {
    useConnectionStore.setState({ activeConnections: [...connections], savedConnections: [] });
    useCatalogStore.setState({ snapshots: { one: ready("users"), two: ready("orders") } });
  });

  it("keeps catalog items when callbacks change and keeps the list when only loading status changes", async () => {
    const { result, rerender } = renderHook(({ onNew }) => usePaletteItems(onNew, openSettings), {
      initialProps: { onNew: vi.fn() }, wrapper: ToastProvider,
    });
    await act(async () => {});
    const initialColumn = column(result.current.items, "one");
    expect(initialColumn?.label).toBe("users.id");

    const onNew = vi.fn();
    rerender({ onNew });
    expect(column(result.current.items, "one")).toBe(initialColumn);
    expect(result.current.items.find((item) => item.id === "cmd:new-connection")?.action).toBe(onNew);

    const beforeLoading = result.current.items;
    const { snapshots } = useCatalogStore.getState();
    act(() => useCatalogStore.setState({ snapshots: { ...snapshots, one: { ...snapshots.one, status: "loading" } } }));
    expect(result.current.catalog[0].snapshot?.status).toBe("loading");
    expect(result.current.items).toBe(beforeLoading);
  });

  it("updates the changed connection while reusing the other connection's catalog items", async () => {
    const { result } = renderHook(() => usePaletteItems(openSettings, openSettings), { wrapper: ToastProvider });
    await act(async () => {});
    const initialColumn = column(result.current.items, "two");
    expect(initialColumn?.label).toBe("orders.id");

    act(() => useCatalogStore.setState(({ snapshots }) => ({ snapshots: { ...snapshots, one: ready("accounts") } })));
    expect(column(result.current.items, "one")?.label).toBe("accounts.id");
    expect(column(result.current.items, "two")).toBe(initialColumn);
  });
});
