import { useEffect, useMemo, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useTranslation } from "../../hooks/useTranslation";
import type { TranslationKey } from "../../lib/i18n/mapping";
import type { McpAccessMode, McpCapability, McpPermissions as PermissionMap, Settings } from "../../stores/settingsStore";
import { Alert, Button, Card, FormField, Select } from "../../shared/ds";
import { useConnectionStore } from "../connection/connectionStore";
import { getMcpConnectionReadOnly } from "./mcpPermissionsApi";

type Scope = "global" | "groups" | "connections";
type Row = { capability: McpCapability; label: TranslationKey; globalOnly?: boolean; sensitive?: boolean };
const rows: Row[] = [
  { capability: "list_connections", label: "mcpPermissionListConnections", globalOnly: true },
  { capability: "connect", label: "mcpPermissionConnect", sensitive: true },
  { capability: "create_connection", label: "mcpPermissionCreateConnection", globalOnly: true, sensitive: true },
  { capability: "disconnect", label: "mcpPermissionDisconnect", sensitive: true },
  { capability: "read_schema", label: "mcpPermissionReadSchema" },
  { capability: "read_data", label: "mcpPermissionReadData" },
  { capability: "insert_data", label: "mcpPermissionInsertData", sensitive: true },
  { capability: "update_data", label: "mcpPermissionUpdateData", sensitive: true },
  { capability: "delete_data", label: "mcpPermissionDeleteData", sensitive: true },
  { capability: "batch_edit", label: "mcpPermissionBatchEdit", sensitive: true },
  { capability: "raw_write", label: "mcpPermissionRawWrite", sensitive: true },
  { capability: "switch_database", label: "mcpPermissionSwitchDatabase", sensitive: true },
  { capability: "create_checkpoint", label: "mcpPermissionCreateCheckpoint", sensitive: true },
  { capability: "list_checkpoints", label: "mcpPermissionListCheckpoints" },
  { capability: "list_saved_queries", label: "mcpPermissionListSavedQueries", globalOnly: true },
];
const readOnlyBlocked = new Set<McpCapability>([
  "connect", "create_connection", "disconnect", "insert_data", "update_data",
  "delete_data", "batch_edit", "raw_write", "create_checkpoint",
]);

function isMode(value: string): value is McpAccessMode {
  return value === "disabled" || value === "manual" || value === "auto";
}
const asciiFold = (value: string) => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

export function McpPermissions({ draft, setDraft }: {
  draft: Settings;
  setDraft: React.Dispatch<React.SetStateAction<Settings>>;
}) {
  const { t } = useTranslation();
  const connections = useConnectionStore((state) => state.savedConnections);
  const [scope, setScope] = useState<Scope>("global");
  const [group, setGroup] = useState("");
  const [connectionId, setConnectionId] = useState("");
  const [liveReadOnly, setLiveReadOnly] = useState<{ id: string; value: boolean | null; failed: boolean } | null>(null);
  const access = draft.mcp_access;
  const groups = useMemo(() => {
    const names = [
      ...draft.custom_groups,
      ...connections.map((connection) => connection.group?.trim()).filter((name): name is string => Boolean(name)),
      ...Object.keys(access.groups),
    ];
    return Array.from(new Map(names.map((name) => [name.toLowerCase(), name])).values()).sort();
  }, [access.groups, connections, draft.custom_groups]);
  const isOrphan = (name: string) => !draft.custom_groups.some((group) => group.toLowerCase() === name.toLowerCase()) &&
    !connections.some((item) => item.group?.toLowerCase() === name.toLowerCase());
  const connection = connections.find((item) => item.id === connectionId);
  useEffect(() => {
    if (scope !== "connections" || !connectionId || !isTauri()) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await getMcpConnectionReadOnly(connectionId);
        if (active) setLiveReadOnly({ id: connectionId, value, failed: false });
      } catch {
        if (active) setLiveReadOnly({ id: connectionId, value: null, failed: true });
      } finally {
        if (active) timer = setTimeout(poll, 2000);
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [scope, connectionId]);
  const readOnlyUnknown = scope === "connections" && isTauri() &&
    (liveReadOnly?.id !== connectionId || liveReadOnly.failed);
  const connectionReadOnly = liveReadOnly?.id === connectionId && !liveReadOnly.failed && liveReadOnly.value !== null
    ? liveReadOnly.value : Boolean(connection?.advanced?.read_only);
  const connectionAllowed = !connection || draft.mcp_filter_mode !== "whitelist" ||
    draft.mcp_allowed_connections.some((item) => asciiFold(item) === asciiFold(connection.id) || asciiFold(item) === asciiFold(connection.name)) ||
    Boolean(connection.group && draft.mcp_allowed_groups.some((item) => asciiFold(item) === asciiFold(connection.group ?? "")));
  const selectedId = scope === "groups"
    ? Object.keys(access.groups).find((name) => name.toLowerCase() === group.toLowerCase()) ?? group
    : connectionId;
  const values: PermissionMap = scope === "global" ? access.global : access[scope][selectedId] ?? {};
  const modes = [
    { value: "disabled", label: t("mcpPermissionDisabled") },
    { value: "manual", label: t("mcpPermissionManual") },
    { value: "auto", label: t("mcpPermissionAuto") },
  ];
  const effective = (capability: McpCapability) => {
    const override = scope === "connections" ? access.connections[connectionId]?.[capability] : undefined;
    const groupName = scope === "groups" ? group : connection?.group;
    const groupKey = Object.keys(access.groups).find((key) => key.toLowerCase() === groupName?.toLowerCase());
    const groupValue = groupKey ? access.groups[groupKey]?.[capability] : undefined;
    if (override) return { mode: override, source: "mcpPermissionSourceConnection" as const };
    if (groupValue) return { mode: groupValue, source: "mcpPermissionSourceGroup" as const };
    return { mode: access.global[capability] ?? "disabled", source: "mcpPermissionSourceGlobal" as const };
  };
  const update = (capability: McpCapability, value: string) => {
    if (value !== "inherit" && !isMode(value)) return;
    setDraft((current) => {
      const previous = current.mcp_access;
      const selected = scope === "global" ? previous.global : previous[scope][selectedId] ?? {};
      const next = { ...selected };
      if (value === "inherit") delete next[capability];
      else if (isMode(value)) next[capability] = value;
      if (scope === "global") return { ...current, mcp_access: { ...previous, global: next } };
      const scoped = { ...previous[scope] };
      if (Object.keys(next).length === 0) delete scoped[selectedId];
      else scoped[selectedId] = next;
      return { ...current, mcp_access: { ...previous, [scope]: scoped } };
    });
  };
  const canEdit = scope === "global" || Boolean(selectedId);
  return (
    <Card title={t("mcpPermissionMatrix")}>
      <div className="flex flex-col gap-4">
        {draft.mcp_access_migration_notice && <Alert tone="info" compact>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("mcpMigrationNotice")}</span>
            <Button size="sm" variant="secondary" onClick={() => setDraft((current) => ({ ...current, mcp_access_migration_notice: false }))}>{t("mcpMigrationDismiss")}</Button>
          </div>
        </Alert>}
        <Alert tone="info" compact>{t("mcpPermissionLimits")}</Alert>
        <Alert tone="warning" compact>{t("mcpPermissionAutoWarning")}</Alert>
        <Alert tone="warning" compact>{t("mcpPermissionRawWarning")}</Alert>
        <FormField label={t("mcpPermissionScope")}>
          <Select value={scope} onChange={(event) => {
            const value = event.target.value;
            if (value === "global" || value === "groups" || value === "connections") setScope(value);
          }} options={[
            { value: "global", label: t("mcpScopeGlobal") },
            { value: "groups", label: t("mcpScopeGroup") },
            { value: "connections", label: t("mcpScopeConnection") },
          ]} />
        </FormField>
        {scope === "groups" && <FormField label={t("mcpChooseGroup")}><Select value={group} onChange={(event) => setGroup(event.target.value)} options={groups.map((name) => ({ value: name, label: isOrphan(name) ? `${name} (${t("mcpPermissionOrphan")})` : name }))} /></FormField>}
        {scope === "connections" && <FormField label={t("mcpChooseConnection")}><Select value={connectionId} onChange={(event) => setConnectionId(event.target.value)} options={connections.map((item) => ({ value: item.id, label: item.name }))} /></FormField>}
        {canEdit && rows.filter((row) => scope === "global" || !row.globalOnly).map((row) => {
          const resolved = effective(row.capability);
          const blocked = (row.capability === "create_connection" && draft.mcp_filter_mode === "whitelist") || (scope === "connections" && !connectionAllowed)
            ? "mcpPermissionBlockedFilter" : draft.mcp_read_only && readOnlyBlocked.has(row.capability)
              ? "mcpPermissionBlockedReadOnly" : scope === "connections" && readOnlyBlocked.has(row.capability)
                ? readOnlyUnknown ? "mcpPermissionReadOnlyUnknown" : connectionReadOnly ? "mcpPermissionBlockedConnectionReadOnly" : null
                : null;
          return <div key={row.capability} className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1"><div>{t(row.label)}</div><small>{t("mcpPermissionEffective")}: {blocked ? t(blocked) : t(resolved.mode === "auto" ? "mcpPermissionAuto" : resolved.mode === "manual" ? "mcpPermissionManual" : "mcpPermissionDisabled")} ({t(resolved.source)})</small></div>
            <div className="min-w-44"><Select aria-label={t(row.label)} value={values[row.capability] ?? (scope === "global" ? "disabled" : "inherit")} onChange={(event) => update(row.capability, event.target.value)} options={scope === "global" ? modes : [{ value: "inherit", label: t("mcpPermissionInherit") }, ...modes]} /></div>
          </div>;
        })}
      </div>
    </Card>
  );
}
