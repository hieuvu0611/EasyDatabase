import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../stores/settingsStore";
import type { ConnectionConfig } from "../../shared/types";
import { finishMcpGroupDeletion, finishMcpGroupRename, stageMcpGroupDeletion, stageMcpGroupRename } from "./mcpGroupPermissions";

const member: ConnectionConfig = { id: "db1", name: "DB", db_type: "postgres", host: "localhost", port: 5432, database: "db", username: "", password: "", connection_string: "", group: "Production" };

describe("MCP group permission lifecycle", () => {
  it("keeps old and new permissions during a rename, then removes the old key", () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.mcp_allowed_groups = ["Production"];
    settings.mcp_access.groups.Production = { delete_data: "disabled", read_data: "manual" };
    const staged = stageMcpGroupRename(settings, "Production", "Critical");
    expect(staged.mcp_access.groups.Production).toEqual(staged.mcp_access.groups.Critical);
    expect(staged.mcp_allowed_groups).toEqual(["Production", "Critical"]);
    const done = finishMcpGroupRename(staged, "Production", "Critical");
    expect(done.mcp_access.groups.Production).toBeUndefined();
    expect(done.mcp_access.groups.Critical.delete_data).toBe("disabled");
    expect(done.mcp_allowed_groups).toEqual(["Critical"]);
    expect(settings.mcp_access.groups.Critical).toBeUndefined();
  });

  it("preserves connection overrides and inherited restrictions before deletion", () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.mcp_allowed_groups = ["Production"];
    settings.mcp_access.groups.Production = { delete_data: "disabled", read_data: "manual" };
    settings.mcp_access.connections.db1 = { read_data: "auto" };
    const staged = stageMcpGroupDeletion(settings, "Production", [member]);
    expect(staged.mcp_access.connections.db1).toEqual({ delete_data: "disabled", read_data: "auto" });
    expect(staged.mcp_allowed_connections).toContain("db1");
    const done = finishMcpGroupDeletion(staged, "Production");
    expect(done.mcp_access.groups.Production).toBeUndefined();
    expect(done.mcp_allowed_groups).toEqual([]);
    expect(done.mcp_access.connections.db1.delete_data).toBe("disabled");
  });

  it("refuses to merge distinct groups and supports case-only renaming", () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.mcp_access.groups.Production = { delete_data: "disabled" };
    settings.mcp_access.groups.Development = { delete_data: "auto" };
    expect(() => stageMcpGroupRename(settings, "Production", "development")).toThrow();
    const done = finishMcpGroupRename(stageMcpGroupRename(settings, "Production", "production"), "Production", "production");
    expect(done.mcp_access.groups.production.delete_data).toBe("disabled");
    expect(done.mcp_access.groups.Production).toBeUndefined();
  });
});
