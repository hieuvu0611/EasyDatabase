import type { ConnectionConfig } from "../../shared/types";

/** Host label for display/search. Never includes credentials: everything up to the last `@` is dropped. */
export function connectionHostLabel(conn: Pick<ConnectionConfig, "host" | "port" | "connection_string">): string {
  if (conn.connection_string && conn.connection_string !== "KEYCHAIN_STORED") {
    const afterScheme = conn.connection_string.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    const host = afterScheme.slice(afterScheme.lastIndexOf("@") + 1).split(/[/?]/, 1)[0];
    return host || "localhost";
  }
  if (!conn.host) return "localhost";
  return conn.port ? `${conn.host}:${conn.port}` : conn.host;
}
