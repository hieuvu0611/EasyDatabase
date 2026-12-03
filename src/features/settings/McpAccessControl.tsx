import { useMemo, useState } from "react";
import type { Settings } from "../../stores/settingsStore";
import type { ConnectionConfig } from "../../shared/types";
import { useConnectionStore } from "../connection/connectionStore";
import { useTranslation } from "../../hooks/useTranslation";
import {
  Button,
  Checkbox,
  EmptyState,
  FormField,
  SearchField,
  SectionLabel,
  SegmentedControl,
} from "../../shared/ds";

interface McpAccessControlProps {
  draft: Settings;
  setDraft: React.Dispatch<React.SetStateAction<Settings>>;
  set: <K extends keyof Settings>(key: K, val: Settings[K]) => void;
}

function matches(conn: ConnectionConfig, q: string): boolean {
  if (!q) return true;
  return [conn.name, conn.database, conn.host, conn.group].some((v) =>
    (v ?? "").toLowerCase().includes(q)
  );
}

export function McpAccessControl({ draft, setDraft, set }: McpAccessControlProps) {
  const { t } = useTranslation();
  const savedConnections = useConnectionStore((s) => s.savedConnections);
  const [search, setSearch] = useState("");

  const { groups, ungrouped, allGroupNames } = useMemo(() => {
    const q = search.toLowerCase().trim();
    const byGroup = new Map<string, ConnectionConfig[]>();
    const loose: ConnectionConfig[] = [];
    const names = new Set<string>();
    for (const conn of savedConnections) {
      const group = conn.group?.trim();
      if (group) names.add(group);
      if (!matches(conn, q)) continue;
      if (group) byGroup.set(group, [...(byGroup.get(group) ?? []), conn]);
      else loose.push(conn);
    }
    for (const g of [...draft.mcp_allowed_groups, ...(draft.custom_groups ?? [])]) {
      if (g.trim()) names.add(g.trim());
    }
    const sorted = Array.from(names).sort();
    return {
      groups: sorted
        .map((name) => ({ name, connections: byGroup.get(name) ?? [] }))
        .filter((g) => !q || g.connections.length > 0 || g.name.toLowerCase().includes(q)),
      ungrouped: loose,
      allGroupNames: sorted,
    };
  }, [savedConnections, draft.mcp_allowed_groups, draft.custom_groups, search]);

  const selectAll = () =>
    setDraft((d) => ({
      ...d,
      mcp_allowed_connections: savedConnections.map((c) => c.id),
      mcp_allowed_groups: allGroupNames,
    }));

  const deselectAll = () =>
    setDraft((d) => ({ ...d, mcp_allowed_connections: [], mcp_allowed_groups: [] }));

  const toggleGroup = (groupName: string, checked: boolean) => {
    const ids = savedConnections.filter((c) => c.group === groupName).map((c) => c.id);
    setDraft((d) => ({
      ...d,
      mcp_allowed_groups: checked
        ? [...d.mcp_allowed_groups.filter((g) => g !== groupName), groupName]
        : d.mcp_allowed_groups.filter((g) => g !== groupName),
      mcp_allowed_connections: checked
        ? Array.from(new Set([...d.mcp_allowed_connections, ...ids]))
        : d.mcp_allowed_connections.filter((id) => !ids.includes(id)),
    }));
  };

  const toggleConnection = (connId: string, checked: boolean) =>
    setDraft((d) => ({
      ...d,
      mcp_allowed_connections: checked
        ? [...d.mcp_allowed_connections.filter((id) => id !== connId), connId]
        : d.mcp_allowed_connections.filter((id) => id !== connId),
    }));

  const connRow = (conn: ConnectionConfig, inherited: boolean) => (
    <Checkbox
      key={conn.id}
      checked={inherited || draft.mcp_allowed_connections.includes(conn.id)}
      disabled={inherited}
      onChange={(e) => toggleConnection(conn.id, e.target.checked)}
      label={conn.name}
      description={`${conn.database || conn.db_type} @ ${conn.host || "localhost"}`}
    />
  );

  const isWhitelist = draft.mcp_filter_mode === "whitelist";

  return (
    <div className="flex flex-col gap-3">
      <FormField label={t("mcpAccessModeLabel")}>
        <div className="w-fit max-w-full">
          <SegmentedControl
            label={t("mcpAccessModeLabel")}
            value={isWhitelist ? "whitelist" : "all"}
            onChange={(v) => set("mcp_filter_mode", v as "all" | "whitelist")}
            options={[
              { value: "all", label: t("mcpAllowAllOption") },
              { value: "whitelist", label: t("mcpWhitelistOption") },
            ]}
          />
        </div>
      </FormField>

      {isWhitelist && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[160px] flex-1">
              <SearchField
                value={search}
                onValueChange={setSearch}
                placeholder={t("searchDatabasesPlaceholder")}
                aria-label={t("searchDatabasesPlaceholder")}
              />
            </div>
            <Button variant="secondary" size="sm" onClick={selectAll}>
              {t("selectAll")}
            </Button>
            <Button variant="secondary" size="sm" onClick={deselectAll}>
              {t("deselectAll")}
            </Button>
          </div>

          {savedConnections.length === 0 ? (
            <EmptyState size="inline" icon="database" title={t("noSavedDatabasesForMcp")} />
          ) : (
            <div className="flex max-h-72 flex-col gap-3 overflow-y-auto">
              {groups.map((grp) => {
                const groupChecked = draft.mcp_allowed_groups.includes(grp.name);
                return (
                  <div key={grp.name} className="flex flex-col gap-2">
                    <SectionLabel count={grp.connections.length}>{grp.name}</SectionLabel>
                    <Checkbox
                      checked={groupChecked}
                      onChange={(e) => toggleGroup(grp.name, e.target.checked)}
                      label={t("mcpAllowedGroupsLabel")}
                      description={groupChecked ? t("groupInherited") : undefined}
                    />
                    <div className="flex flex-col gap-2 pl-6">
                      {grp.connections.map((c) => connRow(c, groupChecked))}
                    </div>
                  </div>
                );
              })}
              {ungrouped.length > 0 && (
                <div className="flex flex-col gap-2">
                  <SectionLabel count={ungrouped.length}>{t("ungroupedLabel")}</SectionLabel>
                  <div className="flex flex-col gap-2 pl-6">
                    {ungrouped.map((c) => connRow(c, false))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
