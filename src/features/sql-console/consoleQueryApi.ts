import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { QueryResult } from "../../shared/types";

export async function runConsoleQuery(
  connId: string,
  sql: string,
  namespace: string | undefined,
  requestId: string,
  readOnly: boolean,
  onReady: (cooperative: boolean) => void,
  onCancelError: (message: string) => void,
): Promise<QueryResult> {
  const unlistenReady = await listen<{ request_id: string; cooperative: boolean }>("console-query-ready", (event) => {
    if (event.payload.request_id === requestId) onReady(event.payload.cooperative);
  });
  let unlistenError: (() => void) | undefined;
  try {
    unlistenError = await listen<{ request_id: string; message: string }>("console-query-cancel-error", (event) => {
      if (event.payload.request_id === requestId) onCancelError(event.payload.message);
    });
    return await invoke<QueryResult>("run_console_query", { connId, sql, namespace, requestId, readOnly });
  } finally {
    unlistenError?.();
    unlistenReady();
  }
}

export const cancelConsoleQuery = (requestId: string) =>
  invoke<void>("cancel_console_query", { requestId });
