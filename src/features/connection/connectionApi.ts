import { invoke } from "@tauri-apps/api/core";
import type { ConnectionConfig, ConnectionMeta } from "../../shared/types";
import { useConnectionStore } from "./connectionStore";

export const loadSavedConnections = async () => {
  const result = await invoke<{ connections: ConnectionConfig[]; migration_deferred: boolean }>("load_saved_connections_with_status");
  useConnectionStore.getState().setCredentialMigrationDeferred(result.migration_deferred);
  return result.connections;
};

export const saveConnection = async (config: ConnectionConfig) => {
  const result = await invoke<{ connection: ConnectionConfig; migration_deferred: boolean }>("save_connection_with_status", { config });
  if (result.migration_deferred) useConnectionStore.getState().setCredentialMigrationDeferred(true);
  return result.connection;
};

export const deleteSavedConnection = (id: string) =>
  invoke<void>("delete_saved_connection", { id });

export const connectConnection = (config: ConnectionConfig) =>
  invoke<ConnectionMeta>("connect", { config });

export const testConnection = (config: ConnectionConfig) =>
  invoke<boolean>("test_connection", { config });

export const disconnectConnection = (id: string) =>
  invoke<void>("disconnect", { id });

export const listConnections = () =>
  invoke<ConnectionMeta[]>("list_connections");
