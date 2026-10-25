import { useState, useMemo } from "react";
import { useErStore, type TableSchema } from "./erStore";
import type { ErDomainRegion } from "./erLayout";
import {
  Badge,
  Button,
  CountBadge,
  EmptyState,
  IconButton,
  ListRow,
  SearchField,
  SectionLabel,
} from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface ErTableQuickJumpProps {
  open: boolean;
  onClose: () => void;
  onFocusTable: (tableName: string) => void;
  onFocusDomainRegion: (region: ErDomainRegion) => void;
}

const FALLBACK_NODE_COLOR = "var(--accent)";

/** Collapsible left column listing every table, with domain shortcuts. */
export function ErTableQuickJump({
  open,
  onClose,
  onFocusTable,
  onFocusDomainRegion,
}: ErTableQuickJumpProps) {
  const { t } = useTranslation();
  const nodes = useErStore((s) => s.nodes);
  const domainRegions = useErStore((s) => s.domainRegions);
  const domainGroups = useErStore((s) => s.domainGroups);
  const selectedTableId = useErStore((s) => s.selectedTableId);
  const setSelectedTableId = useErStore((s) => s.setSelectedTableId);
  const setHoveredTableId = useErStore((s) => s.setHoveredTableId);
  const expandAllTables = useErStore((s) => s.expandAllTables);
  const collapseAllTables = useErStore((s) => s.collapseAllTables);

  const [filter, setFilter] = useState("");

  const filteredNodes = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter((n) => {
      if (n.id.toLowerCase().includes(q)) return true;
      const dom = (n.data?.domain as string | undefined) || "";
      if (dom.toLowerCase().includes(q)) return true;
      const schema = n.data?.tableSchema as TableSchema | undefined;
      return (schema?.columns || []).some((c) =>
        c.name.toLowerCase().includes(q)
      );
    });
  }, [nodes, filter]);

  if (!open) return null;

  return (
    <nav
      aria-label={t("erQuickJumpTitle")}
      className="flex flex-col h-full w-full overflow-hidden"
      style={{ background: "var(--surface)" }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="flex flex-col shrink-0"
        style={{
          gap: "var(--space-2)",
          padding: "var(--space-3)",
          borderBottom: "1px solid var(--separator)",
        }}
      >
        <SectionLabel
          actions={
            <>
              <IconButton
                size="sm"
                icon="chevrons-ud"
                label={t("erExpandAllTooltip")}
                onClick={expandAllTables}
              />
              <IconButton
                size="sm"
                icon="chevrons-left"
                label={t("erCollapseAllTooltip")}
                onClick={collapseAllTables}
              />
              <IconButton
                size="sm"
                icon="x"
                label={t("erCloseNavigatorLabel")}
                onClick={onClose}
              />
            </>
          }
        >
          {t("erQuickJumpTitle")}{" "}
          <CountBadge count={filteredNodes.length} max={9999} />
        </SectionLabel>
        <SearchField
          value={filter}
          onValueChange={setFilter}
          placeholder={t("erQuickJumpFilterPlaceholder")}
          aria-label={t("erQuickJumpFilterPlaceholder")}
        />
      </div>

      {domainRegions.length > 0 && !filter.trim() ? (
        <div
          className="flex flex-wrap shrink-0"
          style={{
            gap: "var(--space-1)",
            padding: "var(--space-2) var(--space-3)",
            borderBottom: "1px solid var(--separator)",
          }}
        >
          {domainRegions.map((reg, idx) => (
            <Button
              key={reg.id}
              size="sm"
              variant="borderless"
              title={domainGroups[idx]?.reason || reg.name}
              aria-label={reg.name}
              icon={
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "var(--radius-pill)",
                    background: reg.color,
                    display: "inline-block",
                  }}
                />
              }
              onClick={() => onFocusDomainRegion(reg)}
            >
              {reg.name} <Badge mono>{reg.tableCount}</Badge>
            </Button>
          ))}
        </div>
      ) : null}

      <div className="flex-1 overflow-y-auto" style={{ padding: "var(--space-2)" }} role="listbox">
        {filteredNodes.length === 0 ? (
          <EmptyState size="inline" title={t("erEmptySchemaTitle")} />
        ) : null}
        {filteredNodes.map((n) => {
          const schema = n.data?.tableSchema as TableSchema | undefined;
          const color = (n.data?.color as string) || FALLBACK_NODE_COLOR;
          const domain = n.data?.domain as string | undefined;
          const colCount = schema?.columns?.length || 0;
          return (
            <div
              key={n.id}
              onMouseEnter={() => setHoveredTableId(n.id)}
              onMouseLeave={() => setHoveredTableId(null)}
            >
              <ListRow
                density="comfortable"
                selected={selectedTableId === n.id}
                leading={
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: "var(--radius-pill)",
                      background: color,
                      display: "inline-block",
                    }}
                  />
                }
                label={<span style={{ fontFamily: "var(--font-mono)" }}>{n.id}</span>}
                description={domain}
                meta={`${colCount} ${t("erColsCount")}`}
                contextMenu={[
                  { label: t("erQuickJumpFocusAction"), icon: "eye", onSelect: () => onFocusTable(n.id) },
                  { label: t("erQuickJumpEditAction"), icon: "pencil", onSelect: () => setSelectedTableId(n.id) },
                ]}
                actions={
                  <IconButton
                    size="sm"
                    icon="pencil"
                    label={t("erQuickJumpEditAction")}
                    onClick={() => setSelectedTableId(n.id)}
                  />
                }
                onClick={() => onFocusTable(n.id)}
              />
            </div>
          );
        })}
      </div>
    </nav>
  );
}
