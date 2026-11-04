import type { Settings } from "../../stores/settingsStore";
import type { ConnectionConfig } from "../../shared/types";

const equal = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/** Preserve group grants and restrictions while members are moved one by one. */
export function stageMcpGroupRename(settings: Settings, oldName: string, newName: string): Settings {
  if (equal(oldName, newName)) return settings;
  const groups = settings.mcp_access.groups;
  const oldKey = Object.keys(groups).find((key) => equal(key, oldName));
  if (Object.keys(groups).some((key) => equal(key, newName))) throw new Error("MCP_GROUP_CONFLICT");
  const oldAllowed = settings.mcp_allowed_groups.some((name) => equal(name, oldName));
  return {
    ...settings,
    mcp_allowed_groups: oldAllowed && !settings.mcp_allowed_groups.some((name) => equal(name, newName))
      ? [...settings.mcp_allowed_groups, newName] : settings.mcp_allowed_groups,
    mcp_access: { ...settings.mcp_access, groups: oldKey ? { ...groups, [newName]: { ...groups[oldKey] } } : groups },
  };
}

export function finishMcpGroupRename(settings: Settings, oldName: string, newName: string): Settings {
  const groups = { ...settings.mcp_access.groups };
  const oldKey = Object.keys(groups).find((key) => equal(key, oldName));
  if (oldKey) {
    const value = groups[oldKey];
    delete groups[oldKey];
    groups[newName] = value;
  }
  return {
    ...settings,
    mcp_allowed_groups: settings.mcp_allowed_groups.map((name) => equal(name, oldName) ? newName : name)
      .filter((name, index, all) => all.findIndex((other) => equal(name, other)) === index),
    mcp_access: { ...settings.mcp_access, groups },
  };
}

/** Materialize inherited settings before removing a group, preventing an
 * ungrouped connection from unexpectedly inheriting a more permissive default. */
export function stageMcpGroupDeletion(settings: Settings, groupName: string, connections: ConnectionConfig[]): Settings {
  const groupKey = Object.keys(settings.mcp_access.groups).find((key) => equal(key, groupName));
  const groupPermissions = groupKey ? settings.mcp_access.groups[groupKey] : {};
  const members = connections.filter((connection) => connection.group && equal(connection.group, groupName));
  const overrides = { ...settings.mcp_access.connections };
  for (const connection of members) {
    overrides[connection.id] = { ...groupPermissions, ...overrides[connection.id] };
  }
  const groupAllowed = settings.mcp_allowed_groups.some((name) => equal(name, groupName));
  return {
    ...settings,
    mcp_allowed_connections: groupAllowed
      ? Array.from(new Set([...settings.mcp_allowed_connections, ...members.map((member) => member.id)]))
      : settings.mcp_allowed_connections,
    mcp_access: { ...settings.mcp_access, connections: overrides },
  };
}

export function finishMcpGroupDeletion(settings: Settings, groupName: string): Settings {
  const groups = Object.fromEntries(Object.entries(settings.mcp_access.groups).filter(([key]) => !equal(key, groupName)));
  return {
    ...settings,
    mcp_allowed_groups: settings.mcp_allowed_groups.filter((name) => !equal(name, groupName)),
    mcp_access: { ...settings.mcp_access, groups },
  };
}
