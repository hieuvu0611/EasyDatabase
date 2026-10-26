import { memo, useMemo, useRef, useEffect, useCallback } from "react";
import { Key, Link2, Pencil, ChevronDown, ChevronUp, Hash } from "lucide-react";
import { useErStore, type TableSchema } from "./erStore";
import {
  analyzeTableColumns,
  DEFAULT_VISIBLE_COLS,
  extractColumnFromHandle,
  formatColumnType,
  NODE_MIN_WIDTH,
} from "./erLayout";
import { IconButton } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

export interface TableNodeTopology {
  extraFkCols: Set<string>;
  connectedCols: Set<string>;
  connectedTables: Set<string>;
  colsByNeighbor: Map<string, string[]>;
}

const EMPTY_TOPOLOGY: TableNodeTopology = {
  extraFkCols: new Set(),
  connectedCols: new Set(),
  connectedTables: new Set(),
  colsByNeighbor: new Map(),
};

export interface TableNodeProps {
  nodeId: string;
  x: number;
  y: number;
  data: {
    tableSchema: TableSchema;
    color: string;
    domain?: string;
    isMongo?: boolean;
  };
  topology?: TableNodeTopology;
  selected?: boolean;
  onStartDrag: (nodeId: string, e: React.PointerEvent<HTMLDivElement>) => void;
  onStartConnect: (
    tableName: string,
    colName: string,
    side: "left" | "right",
    e: React.PointerEvent<HTMLElement>
  ) => void;
}

export const TableNode = memo(
  ({
    nodeId,
    x,
    y,
    data,
    topology,
    selected,
    onStartDrag,
    onStartConnect,
  }: TableNodeProps) => {
    const { t } = useTranslation();
    const { tableSchema, color, domain } = data;
    const tableName = tableSchema.name;

    const viewMode = useErStore((s) => s.viewMode);
    const isExpanded = useErStore((s) => s.expandedTables.includes(tableName));
    const searchQuery = useErStore((s) => s.searchQuery);
    const isLargeGraph = useErStore((s) => s.nodes.length > 30);
    const isFocusedTable = useErStore((s) => s.focusedTableId === tableName);
    const setSelectedTableId = useErStore((s) => s.setSelectedTableId);
    const setHoveredTableId = useErStore((s) => s.setHoveredTableId);
    const toggleTableExpanded = useErStore((s) => s.toggleTableExpanded);
    const toggleFocusedTable = useErStore((s) => s.toggleFocusedTable);

    const { extraFkCols, connectedCols, connectedTables, colsByNeighbor } =
      topology || EMPTY_TOPOLOGY;

    // Primitive selector for hover role: unrelated tables stay "dimmed" -> "dimmed" and DO NOT re-render
    const hoverRole = useErStore((s) => {
      const h = s.hoveredTableId;
      if (!h) return "none";
      if (h === tableName) return "self";
      if (connectedTables.has(h)) return "neighbor";
      return "dimmed";
    });

    const activeHoveredNeighbor = useErStore((s) => {
      const h = s.hoveredTableId;
      if (!h) return null;
      if (h === tableName || connectedTables.has(h)) return h;
      return null;
    });

    const selectedEdgeCol = useErStore((s) => {
      const selId = s.selectedEdgeId;
      if (!selId) return null;
      const edge = s.edges.find((e) => e.id === selId);
      if (!edge) return null;
      if (edge.source === tableName) {
        return (
          (edge.data?.sourceCol as string | undefined) ||
          extractColumnFromHandle(edge.sourceHandle) ||
          "__connected"
        );
      }
      if (edge.target === tableName) {
        return (
          (edge.data?.targetCol as string | undefined) ||
          extractColumnFromHandle(edge.targetHandle) ||
          "__connected"
        );
      }
      return "__dimmed";
    });

    const activeHighlightCols = useMemo(() => {
      const set = new Set<string>();
      if (selectedEdgeCol && selectedEdgeCol !== "__dimmed") {
        set.add(selectedEdgeCol);
      }
      if (activeHoveredNeighbor === tableName) {
        for (const c of connectedCols) set.add(c);
      } else if (activeHoveredNeighbor) {
        const cols = colsByNeighbor.get(activeHoveredNeighbor);
        if (cols) {
          for (const c of cols) set.add(c);
        }
      }
      return set;
    }, [
      selectedEdgeCol,
      activeHoveredNeighbor,
      tableName,
      connectedCols,
      colsByNeighbor,
    ]);

    const analysis = useMemo(
      () => analyzeTableColumns(tableSchema, viewMode, isExpanded, extraFkCols),
      [tableSchema, viewMode, isExpanded, extraFkCols]
    );

    const normalizedQuery = searchQuery.trim().toLowerCase();
    const matchesTableName =
      normalizedQuery.length > 0 &&
      tableName.toLowerCase().includes(normalizedQuery);
    const matchingColumns = useMemo(() => {
      if (!normalizedQuery) return new Set<string>();
      return new Set(
        (tableSchema.columns || [])
          .filter((c) => c.name.toLowerCase().includes(normalizedQuery))
          .map((c) => c.name)
      );
    }, [tableSchema.columns, normalizedQuery]);

    const matchesSearch =
      !normalizedQuery || matchesTableName || matchingColumns.size > 0;

    const isDimmed =
      !matchesSearch ||
      hoverRole === "dimmed" ||
      selectedEdgeCol === "__dimmed";

    const isHighlightedNeighbor =
      hoverRole === "neighbor" ||
      (selectedEdgeCol !== null && selectedEdgeCol !== "__dimmed") ||
      (Boolean(normalizedQuery) && matchesSearch);

    const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(
      () => () => {
        if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      },
      []
    );

    const handleMouseEnter = useCallback(() => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      if (isLargeGraph) {
        hoverTimerRef.current = setTimeout(() => {
          setHoveredTableId(tableName);
        }, 70);
      } else {
        setHoveredTableId(tableName);
      }
    }, [isLargeGraph, setHoveredTableId, tableName]);

    const handleMouseLeave = useCallback(() => {
      if (hoverTimerRef.current) {
        clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      if (hoverRole === "self") {
        setHoveredTableId(null);
      }
    }, [hoverRole, setHoveredTableId]);

    const accentColor = color || "#3b82f6";
    const totalCols = tableSchema.columns?.length || 0;
    const pkCount = useMemo(
      () => (tableSchema.columns || []).filter((c) => c.is_pk).length,
      [tableSchema.columns]
    );
    const fkCount = analysis.fkColumns.size;
    const canToggleExpand =
      viewMode === "all" && totalCols > DEFAULT_VISIBLE_COLS;

    const snappedX = Math.round(x);
    const snappedY = Math.round(y);

    return (
      <div
        data-er-node-id={nodeId}
        data-er-table={tableName}
        onPointerDown={(e) => onStartDrag(nodeId, e)}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setSelectedTableId(tableName);
        }}
        className={`er-table-node pointer-events-auto absolute rounded-lg border bg-elevated text-fg select-none cursor-grab active:cursor-grabbing ${
          selected || hoverRole === "self"
            ? "border-accent z-20"
            : isHighlightedNeighbor
            ? "border-accent/80 z-10"
            : "border-border"
        } ${isDimmed ? "opacity-35" : ""}`}
        style={{
          width: `${NODE_MIN_WIDTH}px`,
          left: `${snappedX}px`,
          top: `${snappedY}px`,
          fontFamily: "var(--font-sans, system-ui, sans-serif)",
        }}
      >
        {/* Node Header */}
        <div
          className="relative px-3 h-[42px] flex items-center justify-between gap-2 border-b border-border rounded-t-lg group/header"
          style={{
            borderTop: `4px solid ${accentColor}`,
          }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: accentColor }}
            />
            <div className="min-w-0 flex-1">
              <div
                className={`font-semibold text-xs tracking-tight truncate ${
                  matchesTableName
                    ? "text-accent underline decoration-accent/60"
                    : "text-fg"
                }`}
                title={tableName}
              >
                {tableName}
              </div>
              {domain && (
                <div
                  className="text-[0.75rem] font-medium truncate leading-none mt-0.5"
                  style={{ color: accentColor }}
                >
                  {domain}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {fkCount > 0 && (
              <span
                className="text-[0.833rem] font-medium px-1.5 py-0.5 rounded bg-accent/12 text-accent-text"
                title={`${fkCount} FK`}
              >
                {fkCount} FK
              </span>
            )}
            <span className="text-[0.833rem] text-muted font-mono bg-hover px-1.5 py-0.5 rounded">
              {totalCols}
            </span>
            <IconButton
              size="sm"
              icon="git-fork"
              tooltip={false}
              pressed={isFocusedTable}
              label={
                isFocusedTable
                  ? t("erExitFocusRelationsAction")
                  : t("erFocusRelationsAction")
              }
              title={
                isFocusedTable
                  ? t("erExitFocusRelationsAction")
                  : t("erFocusRelationsAction")
              }
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                toggleFocusedTable(tableName);
              }}
            />
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedTableId(tableName);
              }}
              title={t("tdDesignerTitle")}
              aria-label={t("tdDesignerTitle")}
              className="p-1 rounded text-muted hover:text-fg hover:bg-hover cursor-pointer"
            >
              <Pencil size={14} style={{ color: "var(--icon-amber)" }} />
            </button>
          </div>
        </div>

        {/* Compact Mode Summary Body */}
        {viewMode === "compact" ? (
          <div className="px-3.5 py-2 flex items-center justify-between text-xs text-muted bg-elevated rounded-b-lg">
            <div className="flex items-center gap-3 text-desc">
              <span className="flex items-center gap-1 text-warn">
                <Key size={14} /> {pkCount} PK
              </span>
              <span className="flex items-center gap-1 text-accent-text">
                <Link2 size={14} /> {fkCount} FK
              </span>
            </div>
            <span className="text-desc text-faint font-mono">
              {totalCols} {t("erColsCount")}
            </span>
          </div>
        ) : (
          /* Columns List */
          <div className="py-1 flex flex-col bg-elevated rounded-b-lg">
            {analysis.visibleColumns.map((col, idx) => {
              const hasPk = col.is_pk;
              const hasFk = analysis.fkColumns.has(col.name);
              const isUnique = analysis.uniqueColumns.has(col.name);
              const isConnected = connectedCols.has(col.name);
              const isColSearchMatch = matchingColumns.has(col.name);
              const isColConnectedHighlight = activeHighlightCols.has(col.name);
              const fkTargets = analysis.fkTargetsByCol.get(col.name);
              const fkTooltip = fkTargets
                ? `FK → ${fkTargets
                    .map((target) => `${target.table}.${target.column}`)
                    .join(", ")}`
                : t("erForeignKeyTitle");

              const formattedType = formatColumnType(col.data_type);

              return (
                <div
                  key={col.name}
                  data-er-table={tableName}
                  data-er-col={col.name}
                  className={`relative px-3 h-[28px] flex items-center justify-between gap-2 text-xs group ${
                    idx !== analysis.visibleColumns.length - 1
                      ? "border-b border-border/30"
                      : ""
                  } ${
                    isColSearchMatch || isColConnectedHighlight
                      ? "bg-accent/15"
                      : "hover:bg-hover/70"
                  }`}
                >
                  {/* Left Connector Dot (for dragging new FK relations) */}
                  <button
                    type="button"
                    data-er-table={tableName}
                    data-er-col={col.name}
                    onPointerDown={(e) =>
                      onStartConnect(tableName, col.name, "left", e)
                    }
                    className={`absolute -left-1.5 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full border border-elevated cursor-crosshair ${
                      isConnected
                        ? "bg-accent"
                        : "bg-faint invisible group-hover:visible hover:!bg-accent"
                    }`}
                    title={`${tableName}.${col.name}`}
                    aria-label={`${tableName}.${col.name}`}
                  />

                  {/* Column Name & Key Icon */}
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    {hasPk ? (
                      <span
                        title={t("erPrimaryKeyLabel")}
                        className="shrink-0 flex items-center justify-center w-3.5"
                      >
                        <Key size={14} className="text-warn" />
                      </span>
                    ) : hasFk ? (
                      <span
                        title={fkTooltip}
                        className="shrink-0 flex items-center justify-center w-3.5"
                      >
                        <Link2 size={14} className="text-accent-text" />
                      </span>
                    ) : isUnique ? (
                      <span
                        title={t("erUniqueIndexTitle")}
                        className="shrink-0 flex items-center justify-center w-3.5"
                      >
                        <Hash size={14} className="text-ok" />
                      </span>
                    ) : (
                      <span className="w-3.5 flex items-center justify-center shrink-0">
                        <span className="w-1 h-1 rounded-full bg-faint" />
                      </span>
                    )}

                    <span
                      className={`font-mono truncate max-w-[155px] ${
                        isColSearchMatch
                          ? "font-bold text-accent"
                          : hasPk
                          ? "font-semibold text-fg"
                          : hasFk
                          ? "font-medium text-fg"
                          : "text-fg"
                      }`}
                      title={
                        fkTargets ? `${col.name} (${fkTooltip})` : col.name
                      }
                    >
                      {col.name}
                    </span>
                  </div>

                  {/* Column Type & Badges */}
                  <div className="flex items-center gap-1 shrink-0">
                    {hasPk && (
                      <span className="text-[0.75rem] font-bold px-1 rounded bg-warn/15 text-warn">
                        PK
                      </span>
                    )}
                    {!hasPk && hasFk && (
                      <span
                        className="text-[0.75rem] font-semibold px-1 rounded bg-accent/15 text-accent-text"
                        title={fkTooltip}
                      >
                        FK
                      </span>
                    )}
                    {!col.nullable && !hasPk && (
                      <span
                        className="text-[0.75rem] text-faint px-0.5"
                        title={t("erNotNullTitle")}
                      >
                        NN
                      </span>
                    )}
                    <span
                      className="text-desc text-muted font-mono truncate max-w-[85px] text-right"
                      title={col.data_type}
                    >
                      {formattedType}
                    </span>
                  </div>

                  {/* Right Connector Dot (for dragging new FK relations) */}
                  <button
                    type="button"
                    data-er-table={tableName}
                    data-er-col={col.name}
                    onPointerDown={(e) =>
                      onStartConnect(tableName, col.name, "right", e)
                    }
                    className={`absolute -right-1.5 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full border border-elevated cursor-crosshair ${
                      isConnected
                        ? "bg-accent"
                        : "bg-faint invisible group-hover:visible hover:!bg-accent"
                    }`}
                    title={`${tableName}.${col.name}`}
                    aria-label={`${tableName}.${col.name}`}
                  />
                </div>
              );
            })}

            {/* Expand / Collapse Footer for large tables */}
            {canToggleExpand && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleTableExpanded(tableName);
                }}
                className="w-full px-3 min-h-[28px] border-t border-border/50 bg-hover/40 hover:bg-hover text-desc font-medium text-muted hover:text-fg flex items-center justify-center gap-1 rounded-b-lg cursor-pointer"
              >
                {isExpanded ? (
                  <>
                    <ChevronUp size={14} />
                    <span>{t("erCollapseCols")}</span>
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} />
                    <span>
                      +{analysis.hiddenCount} {t("erMoreCols")}
                    </span>
                  </>
                )}
              </button>
            )}

            {/* Keys-only mode subtle indicator if columns are hidden */}
            {viewMode === "keys" && analysis.hiddenCount > 0 && (
              <div className="px-3 py-1 border-t border-border/40 bg-surface/50 text-[0.833rem] text-faint font-mono text-center rounded-b-lg">
                +{analysis.hiddenCount} {t("erMoreCols")}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);

TableNode.displayName = "TableNode";
