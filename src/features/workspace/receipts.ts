import { useWorkspaceStore, type ConsoleRunReceipt } from "../../stores/workspaceStore";
import type { ErDiagramReceipt } from "../er-diagram/erDiagramRequests";

export function awaitErDiagramReceipt(operationId: string, timeoutMs: number): Promise<ErDiagramReceipt | null> {
  const existing = useWorkspaceStore.getState().erDiagramReceipts.get(operationId);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const finish = (receipt: ErDiagramReceipt | null) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(receipt);
    };
    const unsubscribe = useWorkspaceStore.subscribe((state) => {
      const receipt = state.erDiagramReceipts.get(operationId);
      if (receipt) finish(receipt);
    });
    const timer = setTimeout(() => finish(null), timeoutMs);
  });
}

/** Error receipt when a console was switched to another connection than the one the run was requested for. */
export function consoleConnectionMismatch(
  expectedConnId: string | undefined,
  actualConnId: string
): ConsoleRunReceipt | null {
  if (!expectedConnId || expectedConnId === actualConnId) return null;
  return {
    status: "error",
    columns: [],
    rows: [],
    rowCount: 0,
    durationMs: 0,
    error: "The console is connected to a different database than the one this action was proposed for, so the query was not run.",
  };
}

/** Resolves with the receipt posted under `operationId`, or null if none arrives in time. */
export function awaitConsoleRunReceipt(
  operationId: string,
  timeoutMs: number
): Promise<ConsoleRunReceipt | null> {
  const existing = useWorkspaceStore.getState().consoleRunReceipts.get(operationId);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const finish = (receipt: ConsoleRunReceipt | null) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(receipt);
    };
    const unsubscribe = useWorkspaceStore.subscribe((state) => {
      const receipt = state.consoleRunReceipts.get(operationId);
      if (receipt) finish(receipt);
    });
    const timer = setTimeout(() => finish(null), timeoutMs);
  });
}

/** Resolves true once the grid consumed the pending filter for `objectId` (i.e. applied it), false on timeout. */
export function awaitFilterApplied(objectId: string, timeoutMs: number): Promise<boolean> {
  if (!useWorkspaceStore.getState().pendingFilters.has(objectId)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (applied: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(applied);
    };
    const unsubscribe = useWorkspaceStore.subscribe((state) => {
      if (!state.pendingFilters.has(objectId)) finish(true);
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}
