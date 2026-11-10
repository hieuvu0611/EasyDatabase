import { invoke } from "@tauri-apps/api/core";

/** Returns null when the connection is not currently open. */
export const getMcpConnectionReadOnly = (connId: string) =>
  invoke<boolean | null>("get_mcp_connection_read_only", { connId });
