import { useState, useMemo } from "react";
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  ListRow,
  SearchField,
  SectionLabel,
  SegmentedControl,
  Skeleton,
} from "../../shared/ds";
import type { SchemaDiffResult, TableDiff } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";

interface SchemaDiffTreeProps {
  loading: boolean;
  schemaDiff: SchemaDiffResult | null;
  selectedTable: TableDiff | null;
  filterMode: "changed" | "all";
  onChangeFilterMode: (mode: "changed" | "all") => void;
  selectedTableNames: Set<string>;
  onToggleTableChecked: (tableName: string) => void;
  onSelectAllChanged: (checked: boolean) => void;
  onSelectTable: (table: TableDiff) => void;
}

const SEARCH_THRESHOLD = 4;
const PREVIEW_COLUMNS = 3;

type DiffTone = "success" | "destructive" | "warning" | "neutral";

const DIFF_TONE: Record<string, DiffTone> = {
  CREATE: "success",
  DROP: "destructive",
  ALTER: "warning",
  EQUAL: "neutral",
};

export function SchemaDiffTree({
  loading,
  schemaDiff,
  selectedTable,
  filterMode,
  onChangeFilterMode,
  selectedTableNames,
  onToggleTableChecked,
  onSelectAllChanged,
  onSelectTable,
}: SchemaDiffTreeProps) {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState("");
  const [showEqual, setShowEqual] = useState(false);

  const allTables = schemaDiff?.tables ?? [];
  const changedTables = allTables.filter((tbl) => tbl.diff_type !== "EQUAL");
  const equalTables = allTables.filter((tbl) => tbl.diff_type === "EQUAL");
  const isChangedMode = filterMode === "changed";

  const matchesQuery = (name: string, q: string) =>
    !q || name.toLowerCase().includes(q);
  const q = searchQuery.trim().toLowerCase();

  const visibleTables = useMemo(() => {
    const base = isChangedMode
      ? changedTables
      : allTables;
    return base.filter((tbl) => matchesQuery(tbl.name, q));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaDiff, isChangedMode, q]);

  const collapsedEqual = isChangedMode
    ? equalTables.filter((tbl) => matchesQuery(tbl.name, q))
    : [];

  const allChangedChecked =
    changedTables.length > 0 &&
    changedTables.every((tbl) => selectedTableNames.has(tbl.name));

  const renderRow = (table: TableDiff) => {
    const isChanged = table.diff_type !== "EQUAL";
    const indexDiffs = table.index_diffs ?? [];
    const fkDiffs = table.fk_diffs ?? [];
    const isDestructive =
      table.diff_type === "DROP" ||
      table.columns.some((col) => col.diff_type === "DROP") ||
      indexDiffs.some((idx) => idx.diff_type === "DROP" || idx.diff_type === "ALTER") ||
      fkDiffs.some((fk) => fk.diff_type === "DROP" || fk.diff_type === "ALTER");
    const allChanges = [
      ...table.columns.map((col) => `${col.diff_type} ${col.name}`),
      ...indexDiffs.map((idx) => `IDX ${idx.diff_type} ${idx.name}`),
      ...fkDiffs.map((fk) => `FK ${fk.diff_type} ${fk.name}`),
    ];
    const previewCols = allChanges
      .slice(0, PREVIEW_COLUMNS)
      .join(", ");
    const extra = allChanges.length - PREVIEW_COLUMNS;
    const description =
      allChanges.length > 0
        ? extra > 0
          ? `${previewCols}, ${t("csMoreColumns").replace("{count}", String(extra))}`
          : previewCols
        : undefined;

    return (
      <ListRow
        key={table.name}
        density="comfortable"
        label={<span style={{ fontFamily: "var(--font-mono)" }}>{table.name}</span>}
        description={description}
        selected={selectedTable?.name === table.name}
        warning={isDestructive ? t("csDestructiveTooltip") : undefined}
        badges={
          <Badge tone={DIFF_TONE[table.diff_type] ?? "neutral"} mono>
            {table.diff_type === "EQUAL"
              ? t("csSchemaEqualBadge")
              : table.diff_type}
          </Badge>
        }
        leading={
          isChanged ? (
            <span onClick={(e) => e.stopPropagation()} className="inline-flex items-center">
              <Checkbox
                checked={selectedTableNames.has(table.name)}
                onChange={() => onToggleTableChecked(table.name)}
                aria-label={table.name}
              />
            </span>
          ) : undefined
        }
        onClick={() => onSelectTable(table)}
      />
    );
  };

  return (
    <aside
      className="flex flex-col overflow-hidden h-full w-full"
      style={{ background: "var(--surface)" }}
      aria-label={t("csTreeAriaLabel")}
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
            schemaDiff ? (
              <Badge tone={changedTables.length > 0 ? "accent" : "success"}>
                {t("csSchemaChangesBadge").replace(
                  "{count}",
                  String(changedTables.length)
                )}
              </Badge>
            ) : undefined
          }
        >
          {t("csDifferenceTreesTitle")}
        </SectionLabel>

        {schemaDiff && allTables.length > 0 ? (
          <>
            <div className="flex flex-wrap items-center justify-between" style={{ gap: "var(--space-2)" }}>
              <SegmentedControl
                size="sm"
                label={t("csDifferenceTreesTitle")}
                value={filterMode}
                onChange={(v) => onChangeFilterMode(v as "changed" | "all")}
                options={[
                  {
                    value: "changed",
                    label: t("csFilterChanged").replace(
                      "{count}",
                      String(changedTables.length)
                    ),
                  },
                  {
                    value: "all",
                    label: t("csFilterAll").replace(
                      "{count}",
                      String(allTables.length)
                    ),
                  },
                ]}
              />
              {changedTables.length > 0 ? (
                <Button
                  size="sm"
                  variant="borderless"
                  className="shrink-0"
                  onClick={() => onSelectAllChanged(!allChangedChecked)}
                >
                  {allChangedChecked
                    ? t("csDeselectAllTables")
                    : t("csSelectAllTables")}
                </Button>
              ) : null}
            </div>
            {allTables.length > SEARCH_THRESHOLD ? (
              <SearchField
                value={searchQuery}
                onValueChange={setSearchQuery}
                placeholder={t("csSearchTablesPlaceholder")}
                aria-label={t("csSearchTablesPlaceholder")}
              />
            ) : null}
          </>
        ) : null}
      </div>

      <div className="flex-1 overflow-y-auto" style={{ padding: "var(--space-2)" }}>
        {!schemaDiff && !loading ? (
          <EmptyState size="inline" icon="table" title={t("csEmptyTreePrompt")} />
        ) : null}

        {loading ? (
          <div className="flex flex-col" style={{ gap: "var(--space-2)", padding: "var(--space-3)" }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        ) : null}

        {schemaDiff && !loading && visibleTables.length === 0 && collapsedEqual.length === 0 ? (
          <EmptyState
            size="inline"
            tone="success"
            icon="check"
            title={t("csFullySyncedTitle")}
            description={t("csFullySyncedDesc")}
          />
        ) : null}

        {schemaDiff && !loading ? (
          <div role="listbox" aria-label={t("csTreeAriaLabel")}>
            {visibleTables.map(renderRow)}
            {collapsedEqual.length > 0 ? (
              <>
                <ListRow
                  role="button"
                  expanded={showEqual}
                  label={
                    showEqual
                      ? t("csHideEqual")
                      : t("csEqualCollapsed").replace(
                          "{count}",
                          String(collapsedEqual.length)
                        )
                  }
                  onClick={() => setShowEqual((v) => !v)}
                />
                {showEqual ? collapsedEqual.map(renderRow) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
