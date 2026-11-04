import { useCallback, useEffect, useMemo, useState } from "react";
import { useConnectionStore } from "../connection/connectionStore";
import { useSettingsStore, type Settings } from "../../stores/settingsStore";
import { saveConnection } from "../connection/connectionApi";
import { saveSettings } from "./schemaApi";
import { useTranslation } from "../../hooks/useTranslation";
import { useToast } from "../../shared/ui/Toast";
import type { ConnectionConfig } from "../../shared/types";
import { finishMcpGroupDeletion, finishMcpGroupRename, stageMcpGroupDeletion, stageMcpGroupRename } from "./mcpGroupPermissions";

export interface ConnectionGroup { name: string; connections: ConnectionConfig[] }

/** Custom connection groups: persisted names, derived grouping for the tree, and the move/create/rename/delete handlers. */
export function useExplorerGroups(savedConnections: ConnectionConfig[], filteredConnections: ConnectionConfig[], filterQuery: string) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const customGroups = useSettingsStore((s) => s.settings.custom_groups || []);
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [moveTargetConn, setMoveTargetConn] = useState<ConnectionConfig | null>(null);
  const [showCreateGroupModal, setShowCreateGroupModal] = useState(false);
  const [renameGroupTarget, setRenameGroupTarget] = useState<string | null>(null);
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<string | null>(null);

  const toggleGroup = useCallback((grp: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(grp)) next.delete(grp);
      else next.add(grp);
      return next;
    });
  }, []);

  const persistSettings = useCallback(async (updated: Settings) => {
    const saved = await saveSettings(updated);
    useSettingsStore.getState().setSettings(saved);
  }, []);

  const persistCustomGroups = useCallback(async (nextGroups: string[]) => {
    const { settings: current, loaded } = useSettingsStore.getState();
    if (!loaded) throw new Error(t("mcpSettingsNotLoaded"));
    const updated: Settings = { ...current, custom_groups: nextGroups };
    await persistSettings(updated);
  }, [persistSettings, t]);

  // Auto-sync any groups from savedConnections into custom_groups so they are never lost
  useEffect(() => {
    if (!settingsLoaded || savedConnections.length === 0) return;
    const currentCustom = useSettingsStore.getState().settings.custom_groups || [];
    const fromConns = savedConnections.map((c) => c.group?.trim()).filter((g): g is string => Boolean(g));
    const missing = fromConns.filter((g) => !currentCustom.includes(g));
    if (missing.length > 0) void persistCustomGroups(Array.from(new Set([...currentCustom, ...missing])))
      .catch((error) => console.error("Failed to save custom groups", error));
  }, [settingsLoaded, savedConnections, persistCustomGroups]);

  const grouped = useMemo(() => {
    const map = new Map<string, ConnectionConfig[]>();
    const ungrouped: ConnectionConfig[] = [];
    const query = filterQuery.toLowerCase().trim();
    const allGroups = new Set<string>(customGroups);
    for (const c of savedConnections) if (c.group?.trim()) allGroups.add(c.group.trim());

    for (const conn of filteredConnections) {
      const grp = conn.group?.trim();
      if (!grp) { ungrouped.push(conn); continue; }
      map.set(grp, [...(map.get(grp) ?? []), conn]);
    }

    const groups: ConnectionGroup[] = [];
    for (const name of Array.from(allGroups).sort()) {
      const conns = map.get(name) ?? [];
      if (!query || name.toLowerCase().includes(query) || conns.length > 0) groups.push({ name, connections: conns });
    }
    return { groups, ungrouped };
  }, [filteredConnections, savedConnections, customGroups, filterQuery]);

  const withUpdatedConnections = async (match: (c: ConnectionConfig) => boolean, group: string | undefined) => {
    for (const conn of savedConnections.filter(match)) {
      const updated: ConnectionConfig = { ...conn, group };
      await saveConnection(updated);
      useConnectionStore.getState().upsertSavedConnection(updated);
    }
  };

  const failed = (key: Parameters<typeof t>[0], e: unknown) => toast(`${t(key)}: ${e}`, "error");

  const moveConnection = async (conn: ConnectionConfig, newGroup?: string) => {
    try {
      const cleanNew = newGroup?.trim() || undefined;
      const cleanOld = conn.group?.trim() || undefined;
      const currentCustom = useSettingsStore.getState().settings.custom_groups || [];
      const nextGroups = Array.from(new Set([...currentCustom, ...[cleanOld, cleanNew].filter((g): g is string => Boolean(g))]));
      if (nextGroups.length !== currentCustom.length) await persistCustomGroups(nextGroups);
      const updated: ConnectionConfig = { ...conn, group: cleanNew };
      await saveConnection(updated);
      useConnectionStore.getState().upsertSavedConnection(updated);
      toast(t("connectionMoved"), "success");
      setMoveTargetConn(null);
    } catch (e) {
      failed("exToastMoveFailed", e);
    }
  };

  const createGroup = async (groupName: string, selectedConnIds: string[]) => {
    const cleanGroup = groupName.trim();
    if (!cleanGroup) return;
    try {
      const current = useSettingsStore.getState().settings;
      const currentCustom = current.custom_groups || [];
      const orphan = (Object.keys(current.mcp_access.groups).some((group) => group.toLowerCase() === cleanGroup.toLowerCase()) ||
        current.mcp_allowed_groups.some((group) => group.toLowerCase() === cleanGroup.toLowerCase())) &&
        !currentCustom.some((group) => group.toLowerCase() === cleanGroup.toLowerCase()) &&
        !savedConnections.some((connection) => connection.group?.toLowerCase() === cleanGroup.toLowerCase());
      if (orphan) throw new Error(t("mcpGroupOrphanConflict"));
      await persistCustomGroups(Array.from(new Set([...currentCustom, cleanGroup])));
      await withUpdatedConnections((c) => selectedConnIds.includes(c.id), cleanGroup);
      toast(t("groupCreated"), "success");
      setShowCreateGroupModal(false);
    } catch (e) {
      failed("exToastCreateGroupFailed", e);
    }
  };

  const renameGroup = async (oldName: string, newName: string) => {
    const cleanName = newName.trim();
    if (!cleanName || oldName === cleanName) { setRenameGroupTarget(null); return; }
    try {
      const current = useSettingsStore.getState().settings;
      if (oldName.toLowerCase() !== cleanName.toLowerCase() &&
          (current.custom_groups.some((group) => group.toLowerCase() === cleanName.toLowerCase()) ||
           Object.keys(current.mcp_access.groups).some((group) => group.toLowerCase() === cleanName.toLowerCase()) ||
           current.mcp_allowed_groups.some((group) => group.toLowerCase() === cleanName.toLowerCase()) ||
           savedConnections.some((connection) => connection.group?.toLowerCase() === cleanName.toLowerCase()))) {
        throw new Error(t("mcpGroupConflict"));
      }
      const staged = stageMcpGroupRename(current, oldName, cleanName);
      await persistSettings(staged);
      await withUpdatedConnections((c) => c.group === oldName, cleanName);
      const latest = useSettingsStore.getState().settings;
      const nextGroups = latest.custom_groups.map((g) => (g === oldName ? cleanName : g));
      if (!nextGroups.includes(cleanName)) nextGroups.push(cleanName);
      await persistSettings({ ...finishMcpGroupRename(latest, oldName, cleanName), custom_groups: nextGroups });
      toast(t("groupRenamed"), "success");
      setRenameGroupTarget(null);
    } catch (e) {
      failed("exToastRenameGroupFailed", e);
    }
  };

  const deleteGroup = async (groupName: string) => {
    setDeleteGroupTarget(null);
    try {
      const current = useSettingsStore.getState().settings;
      await persistSettings(stageMcpGroupDeletion(current, groupName, savedConnections));
      await withUpdatedConnections((c) => c.group === groupName, undefined);
      const latest = useSettingsStore.getState().settings;
      await persistSettings({ ...finishMcpGroupDeletion(latest, groupName), custom_groups: latest.custom_groups.filter((g) => g !== groupName) });
      toast(t("groupDeleted"), "success");
    } catch (e) {
      failed("exToastDeleteGroupFailed", e);
    }
  };

  return {
    grouped, collapsedGroups, toggleGroup,
    moveTargetConn, setMoveTargetConn, showCreateGroupModal, setShowCreateGroupModal,
    renameGroupTarget, setRenameGroupTarget, deleteGroupTarget, setDeleteGroupTarget,
    existingGroupNames: grouped.groups.map((g) => g.name),
    moveConnection, createGroup, renameGroup, deleteGroup,
  };
}
