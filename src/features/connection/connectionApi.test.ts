import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { loadSavedConnections, saveConnection } from "./connectionApi";
import { useConnectionStore } from "./connectionStore";
import type { ConnectionConfig } from "../../shared/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const config: ConnectionConfig = {
  id: "test", name: "Test", db_type: "postgres", host: "localhost", port: 5432,
  database: "db", username: "user", password: "", connection_string: "KEYCHAIN_STORED",
};

beforeEach(() => {
  vi.resetAllMocks();
  useConnectionStore.getState().setCredentialMigrationDeferred(false);
});

describe("credential migration status", () => {
  it("reports a deferred migration and clears the warning after a successful retry", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ connections: [config], migration_deferred: true })
      .mockResolvedValueOnce({ connections: [config], migration_deferred: false });
    expect(await loadSavedConnections()).toEqual([config]);
    expect(useConnectionStore.getState().credentialMigrationDeferred).toBe(true);
    await loadSavedConnections();
    expect(useConnectionStore.getState().credentialMigrationDeferred).toBe(false);
  });

  it("reports a deferred migration when a connection is saved", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ connection: config, migration_deferred: true });
    expect(await saveConnection(config)).toEqual(config);
    expect(useConnectionStore.getState().credentialMigrationDeferred).toBe(true);
  });
});
