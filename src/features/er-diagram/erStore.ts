import { create, createStore, useStore, type StateCreator, type StoreApi } from "zustand";
import { createContext, useContext, useRef, type ReactNode, createElement } from "react";
import {
  MarkerType,
  type Node,
  type Edge,
  type OnNodesChange,
  type OnEdgesChange,
  applyNodeChanges,
  applyEdgeChanges,
} from "@xyflow/react";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, DbType } from "../../shared/types";
import {
  describeTable,
  describeSchema,
  listAllForeignKeys,
  listDatabases,
  listForeignKeys,
  listIndexes,
  listTables,
  switchMongoDb,
} from "../explorer/schemaApi";
import { aiArrangeErLayout, loadErLayout, saveErLayout } from "./erApi";
import { currentEgressPolicy, filterAllowedTables, isTableAllowed } from "../../lib/egressPolicy";
import {
  buildHeuristicDomains,
  computeCleanLayout,
  computeDomainClusterLayout,
  computeDomainRegionsFromNodes,
  extractColumnFromHandle,
  hasLayoutCollisions,
  inferImplicitRelationsFromSchema,
  normalizeErEdgeStyle,
  normalizeErLayoutMode,
  normalizeErViewMode,
  parseErLayoutPromptHints,
  resolveOptimalEdgeHandles,
  type ErDomainGroup,
  type ErDomainRegion,
  type ErEdgeStyle,
  type ErLayoutMode,
  type ErViewMode,
  type VirtualEdgeSpec,
} from "./erLayout";
import {
  computeFocusedSubgraphLayout,
  getRelatedTableNames,
  type ErRelationFocusDepth,
} from "./erRelationFocus";

export interface TableSchema {
  name: string;
  columns: ColumnInfo[];
  foreignKeys: ForeignKeyInfo[];
  indexes: IndexInfo[];
}

export interface DbSchema {
  tables: Record<string, TableSchema>;
}

interface SavedLayout {
  nodes: { id: string; position: { x: number; y: number }; color?: string; domain?: string }[];
  virtualEdges?: VirtualEdgeSpec[];
  domains?: ErDomainGroup[];
  layoutMode?: ErLayoutMode;
  viewMode?: ErViewMode;
  edgeStyle?: ErEdgeStyle;
  userArranged?: boolean;
  aiThinkingSteps?: string[];
  aiProvider?: string | null;
  aiCustomPrompt?: string;
  aiPromptHistory?: string[];
}

const DOMAIN_PALETTE = [
  "#3b82f6", // Blue
  "#8b5cf6", // Violet
  "#10b981", // Emerald
  "#f59e0b", // Amber
  "#06b6d4", // Cyan
  "#ec4899", // Pink
  "#f97316", // Orange
  "#6366f1", // Indigo
];

function getDefaultTableColor(tableName: string, index: number): string {
  const prefix = tableName.includes("_")
    ? tableName.split("_")[0].toLowerCase()
    : tableName.toLowerCase().slice(0, 4);
  let hash = 0;
  for (let i = 0; i < prefix.length; i++) {
    hash = (hash * 31 + prefix.charCodeAt(i)) >>> 0;
  }
  return DOMAIN_PALETTE[(hash + index) % DOMAIN_PALETTE.length];
}

function buildStyledEdge(params: {
  id: string;
  source: string;
  sourceCol: string;
  target: string;
  targetCol: string;
  isVirtual?: boolean;
  isInferred?: boolean;
  animated?: boolean;
  fkName?: string | null;
  onUpdate?: string | null;
  onDelete?: string | null;
}): Edge {
  const {
    id,
    source,
    sourceCol,
    target,
    targetCol,
    isVirtual = false,
    isInferred = false,
    animated = false,
    fkName,
    onUpdate,
    onDelete,
  } = params;

  const strokeColor = isInferred
    ? "#a855f7"
    : isVirtual
    ? "#f59e0b"
    : "#3b82f6";

  const className = isInferred
    ? "inferred-edge"
    : isVirtual
    ? "virtual-edge"
    : "sql-edge";

  return {
    id,
    source,
    sourceHandle: `${sourceCol}-right`,
    target,
    targetHandle: `${targetCol}-left`,
    type: "smoothstep",
    style: {
      stroke: strokeColor,
      strokeWidth: 2,
      ...(isVirtual || isInferred ? { strokeDasharray: "6,4" } : {}),
    },
    markerEnd: {
      type: MarkerType.ArrowClosed,
      width: 15,
      height: 15,
      color: strokeColor,
    },
    className,
    animated,
    data: {
      isVirtual,
      isInferred,
      sourceCol,
      targetCol,
      fkName,
      onUpdate,
      onDelete,
      label: `${source}.${sourceCol} → ${target}.${targetCol}`,
    },
  };
}

export interface ErState {
  nodes: Node[];
  edges: Edge[];
  initialSchema: DbSchema | null;
  currentSchema: DbSchema | null;
  loading: boolean;
  saving: boolean;
  savedRecently: boolean;
  error: string | null;
  selectedTableId: string | null;
  hoveredTableId: string | null;
  selectedEdgeId: string | null;
  connectionId: string | null;
  dbType: DbType | null;
  database: string | null;
  availableDatabases: string[];

  // Display & Layout Controls
  layoutMode: ErLayoutMode;
  viewMode: ErViewMode;
  edgeStyle: ErEdgeStyle;
  searchQuery: string;
  expandedTables: string[];
  showInferredEdges: boolean;
  lowDetailZoom: boolean;
  layoutVersion: number;
  domainGroups: ErDomainGroup[];
  domainRegions: ErDomainRegion[];
  aiArranging: boolean;
  aiNotice: { type: "ai" | "fallback"; domainCount: number } | null;
  aiThinkingSteps: string[];
  aiProvider: string | null;
  aiError: string | null;
  aiPanelOpen: boolean;
  aiCustomPrompt: string;
  aiPromptHistory: string[];
  isFullscreen: boolean;
  isToolbarCollapsed: boolean;
  isMiniMapVisible: boolean;
  focusedTableId: string | null;
  focusDepth: ErRelationFocusDepth;
  onlyRelatedTables: boolean;
  unfilteredPositions: Record<string, { x: number; y: number }> | null;

  // Actions
  loadSchema: (connId: string, dbType: DbType, database?: string) => Promise<void>;
  switchDatabase: (database: string) => Promise<void>;
  saveLayout: () => Promise<void>;
  onNodesChange: OnNodesChange;
  onEdgesChange: OnEdgesChange;
  updateNodePosition: (id: string, x: number, y: number) => void;
  updateNodeColor: (id: string, color: string) => void;
  setSelectedTableId: (id: string | null) => void;
  setHoveredTableId: (id: string | null) => void;
  setSelectedEdgeId: (id: string | null) => void;
  setLayoutMode: (mode: ErLayoutMode) => void;
  setViewMode: (mode: ErViewMode) => void;
  setEdgeStyle: (style: ErEdgeStyle) => void;
  setSearchQuery: (query: string) => void;
  toggleTableExpanded: (tableName: string) => void;
  expandAllTables: () => void;
  collapseAllTables: () => void;
  setShowInferredEdges: (show: boolean) => void;
  setLowDetailZoom: (low: boolean) => void;
  clearAiNotice: () => void;
  clearDomainGroups: () => void;
  setAiPanelOpen: (open: boolean) => void;
  setAiCustomPrompt: (prompt: string) => void;
  arrangeWithAi: (customPromptOverride?: string) => Promise<void>;
  setIsFullscreen: (val: boolean | ((prev: boolean) => boolean)) => void;
  setIsToolbarCollapsed: (val: boolean | ((prev: boolean) => boolean)) => void;
  setIsMiniMapVisible: (val: boolean | ((prev: boolean) => boolean)) => void;
  setFocusedTable: (tableId: string | null, depth?: ErRelationFocusDepth) => void;
  toggleFocusedTable: (tableId: string) => void;
  setFocusDepth: (depth: ErRelationFocusDepth) => void;
  setOnlyRelatedTables: (onlyRelated: boolean) => void;
  clearRelationFilter: () => void;

  // Modeling Actions (Modify visual state)
  addTable: (name: string) => void;
  deleteTable: (name: string) => void;
  updateTable: (oldName: string, updated: TableSchema, colRenameMap?: Map<string, string>) => void;
  addEdgeConnection: (sourceTable: string, sourceCol: string, targetTable: string, targetCol: string) => void;
  deleteEdgeConnection: (edgeId: string) => void;
  resetLayout: (modeOverride?: ErLayoutMode) => void;
}

export const erStoreCreator: StateCreator<ErState> = (set, get) => {
  let savedRecentlyTimer: ReturnType<typeof setTimeout> | null = null;

  const applyRelationFilter = (next: {
    focusedTableId: string | null;
    focusDepth: ErRelationFocusDepth;
    onlyRelatedTables: boolean;
  }) => {
    const state = get();
    const { currentSchema } = state;
    if (!currentSchema) {
      set({
        focusedTableId: next.focusedTableId,
        focusDepth: next.focusDepth,
        onlyRelatedTables: next.onlyRelatedTables,
      });
      return;
    }

    const wasFiltered = Boolean(state.focusedTableId || state.onlyRelatedTables);
    const isNowFiltered = Boolean(next.focusedTableId || next.onlyRelatedTables);

    const snapshot: Record<string, { x: number; y: number }> | null = isNowFiltered
      ? wasFiltered && state.unfilteredPositions
        ? state.unfilteredPositions
        : Object.fromEntries(
            state.nodes.map((n) => [n.id, { x: n.position.x, y: n.position.y }])
          )
      : null;

    const layoutMode = normalizeErLayoutMode(state.layoutMode);
    const viewMode = normalizeErViewMode(state.viewMode);
    const edgeStyle = normalizeErEdgeStyle(state.edgeStyle);
    const expandedSet = new Set(state.expandedTables);

    if (!isNowFiltered) {
      const restoredPositions = state.unfilteredPositions || {};
      const nextNodes = state.nodes.map((n) => ({
        ...n,
        position: restoredPositions[n.id] || n.position,
      }));
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        state.edges,
        viewMode,
        expandedSet,
        edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              nextNodes,
              state.domainGroups,
              viewMode,
              expandedSet
            )
          : [];
      set({
        focusedTableId: null,
        focusDepth: next.focusDepth,
        onlyRelatedTables: false,
        unfilteredPositions: null,
        nodes: nextNodes,
        edges: nextEdges,
        domainRegions: nextRegions,
        layoutVersion: state.layoutVersion + 1,
      });
      return;
    }

    const allTableNames = Object.keys(currentSchema.tables);
    const visibleSet = getRelatedTableNames(allTableNames, state.edges, {
      focusedTableId: next.focusedTableId,
      focusDepth: next.focusDepth,
      onlyRelatedTables: next.onlyRelatedTables,
    });

    const subgraphPositions = computeFocusedSubgraphLayout({
      tablesByName: currentSchema.tables,
      visibleTableNames: visibleSet,
      edges: state.edges,
      layoutMode,
      viewMode,
      expandedTables: expandedSet,
      showInferredEdges: state.showInferredEdges,
      focusedTableId: next.focusedTableId,
    });

    const nextNodes = state.nodes.map((n) =>
      visibleSet.has(n.id) && subgraphPositions[n.id]
        ? { ...n, position: subgraphPositions[n.id] }
        : n
    );
    const nextEdges = resolveOptimalEdgeHandles(
      nextNodes,
      state.edges,
      viewMode,
      expandedSet,
      edgeStyle
    );
    const nextRegions =
      !next.focusedTableId && state.domainGroups.length > 0
        ? computeDomainRegionsFromNodes(
            nextNodes.filter((n) => visibleSet.has(n.id)),
            state.domainGroups,
            viewMode,
            expandedSet
          )
        : [];

    set({
      focusedTableId: next.focusedTableId,
      focusDepth: next.focusDepth,
      onlyRelatedTables: next.onlyRelatedTables,
      unfilteredPositions: snapshot,
      nodes: nextNodes,
      edges: nextEdges,
      domainRegions: nextRegions,
      layoutVersion: state.layoutVersion + 1,
    });
  };

  return {
  nodes: [],
  edges: [],
  initialSchema: null,
  currentSchema: null,
  loading: false,
  saving: false,
  savedRecently: false,
  error: null,
  selectedTableId: null,
  hoveredTableId: null,
  selectedEdgeId: null,
  connectionId: null,
  dbType: null,
  database: null,
  availableDatabases: [],

  layoutMode: "hierarchical",
  viewMode: "all",
  edgeStyle: "smoothstep",
  searchQuery: "",
  expandedTables: [],
  showInferredEdges: true,
  lowDetailZoom: false,
  layoutVersion: 0,
  domainGroups: [],
  domainRegions: [],
  aiArranging: false,
  aiNotice: null,
  aiThinkingSteps: [],
  aiProvider: null,
  aiError: null,
  aiPanelOpen: false,
  aiCustomPrompt: "",
  aiPromptHistory: [],
  isFullscreen: false,
  isToolbarCollapsed: false,
  isMiniMapVisible: true,
  focusedTableId: null,
  focusDepth: 1,
  onlyRelatedTables: false,
  unfilteredPositions: null,

  loadSchema: async (connId, dbType, database) => {
    set({
      loading: true,
      error: null,
      connectionId: connId,
      dbType,
      database: database || null,
      selectedTableId: null,
      selectedEdgeId: null,
      focusedTableId: null,
      onlyRelatedTables: false,
      unfilteredPositions: null,
      aiNotice: null,
      aiError: null,
    });

    try {
      // Discover available databases/schemas for switcher dropdown
      let availableDbs: string[] = [];
      try {
        availableDbs = await listDatabases(connId);
      } catch {
        availableDbs = [];
      }

      let activeDb = database?.trim() || (dbType === "postgres" ? "public" : null);
      if (!activeDb && availableDbs.length > 0) {
        if (dbType === "postgres") {
          activeDb = availableDbs.includes("public") ? "public" : availableDbs[0];
        } else if (dbType === "mongodb") {
          activeDb = availableDbs[0];
        }
      }

      if (activeDb) {
        try {
          await switchMongoDb(connId, activeDb);
        } catch {
          // Non-fatal if engine doesn't support switching
        }
      }

      // 1. Fetch tables, columns, and foreign keys in bulk when relational
      let schemaTables: { table_name: string; columns: ColumnInfo[] }[] = [];
      let bulkFksMap: Record<string, ForeignKeyInfo[]> | null = null;
      const isRelational = dbType === "postgres" || dbType === "mysql";

      if (isRelational) {
        const fetchBulkFks = async (): Promise<Record<string, ForeignKeyInfo[]> | null> => {
          try {
            if (typeof listAllForeignKeys === "function") {
              const res = await listAllForeignKeys(connId);
              if (res && typeof res === "object") return res;
            }
          } catch {
            // Fallback to per-table listForeignKeys if bulk call is unavailable
          }
          return null;
        };

        const [schemaRes, fksRes] = await Promise.all([
          describeSchema(connId).catch((err) => {
            console.warn("Failed to describeSchema in one call, falling back:", err);
            return [] as { table_name: string; columns: ColumnInfo[] }[];
          }),
          fetchBulkFks(),
        ]);
        schemaTables = schemaRes;
        bulkFksMap = fksRes;
      }

      let tableInfos =
        schemaTables.length > 0
          ? schemaTables.map((t) => ({ name: t.table_name }))
          : await listTables(connId);

      // If MongoDB returned 0 collections on the initial DB and other DBs exist, try finding a non-empty DB
      if (!database && tableInfos.length === 0 && availableDbs.length > 1 && dbType === "mongodb") {
        for (const candidateDb of availableDbs) {
          if (candidateDb === activeDb) continue;
          try {
            await switchMongoDb(connId, candidateDb);
            const candidateTables = await listTables(connId);
            if (candidateTables.length > 0) {
              activeDb = candidateDb;
              tableInfos = candidateTables;
              break;
            }
          } catch {
            // ignore
          }
        }
      }

      const columnsMap = new Map(schemaTables.map((t) => [t.table_name, t.columns]));
      const tables: TableSchema[] = [];
      // Skip per-table index introspection on large schemas (>20 tables) to avoid N redundant IPC & DB queries
      const shouldFetchIndexes = tableInfos.length <= 20;

      const BATCH_SIZE = 20;
      for (let i = 0; i < tableInfos.length; i += BATCH_SIZE) {
        const batch = tableInfos.slice(i, i + BATCH_SIZE);
        const batchResults = await Promise.all(
          batch.map(async (info) => {
            const cachedCols = columnsMap.get(info.name);
            const colsPromise =
              cachedCols && cachedCols.length > 0
                ? Promise.resolve({ status: "fulfilled" as const, value: cachedCols })
                : describeTable(connId, info.name).then(
                    (v) => ({ status: "fulfilled" as const, value: v }),
                    (e) => ({ status: "rejected" as const, reason: e })
                  );

            const indexesPromise = shouldFetchIndexes
              ? listIndexes(connId, info.name).then(
                  (v) => ({ status: "fulfilled" as const, value: v }),
                  (e) => ({ status: "rejected" as const, reason: e })
                )
              : Promise.resolve({ status: "fulfilled" as const, value: [] as IndexInfo[] });

            const fksPromise = !isRelational
              ? Promise.resolve({ status: "fulfilled" as const, value: [] as ForeignKeyInfo[] })
              : bulkFksMap !== null
              ? Promise.resolve({
                  status: "fulfilled" as const,
                  value: bulkFksMap[info.name] ?? [],
                })
              : listForeignKeys(connId, info.name).then(
                  (v) => ({ status: "fulfilled" as const, value: v }),
                  (e) => ({ status: "rejected" as const, reason: e })
                );

            const [cols, indexList, fkListResult] = await Promise.all([
              colsPromise,
              indexesPromise,
              fksPromise,
            ]);

            return {
              name: info.name,
              columns: cols.status === "fulfilled" ? cols.value : [],
              indexes: indexList.status === "fulfilled" ? indexList.value : [],
              foreignKeys: fkListResult.status === "fulfilled" ? fkListResult.value : [],
            };
          })
        );
        tables.push(...batchResults);
      }

      const dbSchema: DbSchema = {
        tables: tables.reduce((acc, t) => {
          acc[t.name] = t;
          return acc;
        }, {} as Record<string, TableSchema>),
      };

      // 2. Fetch saved layout
      const layoutStr = await loadErLayout(connId, activeDb || undefined);
      let saved: SavedLayout | null = null;
      if (layoutStr) {
        try {
          saved = JSON.parse(layoutStr);
        } catch {
          console.error("Failed to parse saved layout JSON");
        }
      }

      const viewMode: ErViewMode = normalizeErViewMode(
        saved?.viewMode,
        normalizeErViewMode(get().viewMode, "all")
      );
      const layoutMode: ErLayoutMode = normalizeErLayoutMode(
        saved?.layoutMode,
        normalizeErLayoutMode(get().layoutMode, "hierarchical")
      );
      const edgeStyle: ErEdgeStyle = normalizeErEdgeStyle(
        saved?.edgeStyle,
        normalizeErEdgeStyle(get().edgeStyle, "smoothstep")
      );

      // 3. Construct edges from Foreign Keys + Virtual Edges + Inferred Relations
      const rawEdges: Edge[] = [];
      const edgeKeys = new Set<string>();

      for (const t of tables) {
        for (const fk of t.foreignKeys) {
          if (!dbSchema.tables[fk.referenced_table]) continue;
          const localCols = fk.columns.split(",").map((c) => c.trim()).filter(Boolean);
          const refCols = fk.referenced_columns.split(",").map((c) => c.trim()).filter(Boolean);

          const pairCount = Math.max(1, Math.min(localCols.length, refCols.length));
          for (let k = 0; k < pairCount; k++) {
            const localCol = localCols[k] || localCols[0];
            const refCol = refCols[k] || refCols[0];
            if (!localCol || !refCol) continue;

            const edgeKey = `${t.name}:${localCol}->${fk.referenced_table}:${refCol}`;
            if (edgeKeys.has(edgeKey)) continue;
            edgeKeys.add(edgeKey);

            rawEdges.push(
              buildStyledEdge({
                id: `fk-${t.name}-${localCol}-${fk.referenced_table}-${refCol}`,
                source: t.name,
                sourceCol: localCol,
                target: fk.referenced_table,
                targetCol: refCol,
                fkName: fk.name,
                onUpdate: fk.on_update,
                onDelete: fk.on_delete,
              })
            );
          }
        }
      }

      // Add saved virtual edges (for MongoDB or custom user-drawn references)
      const validVirtualEdges: VirtualEdgeSpec[] = [];
      if (saved?.virtualEdges) {
        for (const ve of saved.virtualEdges) {
          if (dbSchema.tables[ve.source] && dbSchema.tables[ve.target]) {
            const srcCol = extractColumnFromHandle(ve.sourceHandle);
            const tgtCol = extractColumnFromHandle(ve.targetHandle);
            const edgeKey = `${ve.source}:${srcCol}->${ve.target}:${tgtCol}`;
            if (edgeKeys.has(edgeKey)) continue;
            edgeKeys.add(edgeKey);

            validVirtualEdges.push(ve);
            rawEdges.push(
              buildStyledEdge({
                id: ve.id || `virtual-${ve.source}-${srcCol}-${ve.target}-${tgtCol}`,
                source: ve.source,
                sourceCol: srcCol,
                target: ve.target,
                targetCol: tgtCol,
                isVirtual: true,
              })
            );
          }
        }
      }

      // If no explicit or virtual edges exist and showInferredEdges is enabled, infer from naming conventions
      if (rawEdges.length === 0 && get().showInferredEdges) {
        const inferred = inferImplicitRelationsFromSchema(tables, edgeKeys);
        for (const inf of inferred) {
          rawEdges.push(
            buildStyledEdge({
              id: inf.id,
              source: inf.sourceTable,
              sourceCol: inf.sourceCol,
              target: inf.targetTable,
              targetCol: inf.targetCol,
              isInferred: true,
            })
          );
        }
      }

      // 4. Compute clean layout or domain-clustered layout
      const savedHasCollisions =
        !saved?.nodes ||
        saved.nodes.length === 0 ||
        (!saved.userArranged && hasLayoutCollisions(saved.nodes, dbSchema.tables, viewMode));

      const activeDomains: ErDomainGroup[] = saved?.domains ?? [];

      const clustered =
        activeDomains.length > 0
          ? computeDomainClusterLayout(tables, activeDomains, {
              mode: layoutMode,
              viewMode,
              virtualEdges: validVirtualEdges,
              inferImplicitRelations: true,
            })
          : null;

      const cleanPositions = clustered
        ? clustered.positions
        : computeCleanLayout(tables, {
            mode: layoutMode,
            viewMode,
            virtualEdges: validVirtualEdges,
            inferImplicitRelations: true,
          });

      const initialNodes: Node[] = tables.map((t, idx) => {
        const savedNode = saved?.nodes.find((n) => n.id === t.name);
        const position =
          !savedHasCollisions && savedNode?.position
            ? savedNode.position
            : cleanPositions[t.name] || { x: 80 + (idx % 4) * 380, y: 80 + Math.floor(idx / 4) * 320 };

        const domainName =
          savedNode?.domain || clustered?.nodeDomains[t.name] || undefined;

        return {
          id: t.name,
          type: "tableNode",
          position,
          data: {
            tableSchema: t,
            color:
              savedNode?.color ||
              clustered?.nodeColors[t.name] ||
              getDefaultTableColor(t.name, idx),
            domain: domainName,
          },
        };
      });

      const finalDomainGroups = clustered ? clustered.domains : activeDomains;
      const finalDomainRegions =
        finalDomainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              initialNodes,
              finalDomainGroups,
              viewMode,
              new Set(get().expandedTables)
            )
          : [];

      const routedEdges = resolveOptimalEdgeHandles(
        initialNodes,
        rawEdges,
        viewMode,
        new Set(get().expandedTables),
        edgeStyle
      );

      set((state) => ({
        nodes: initialNodes,
        edges: routedEdges,
        initialSchema: dbSchema,
        currentSchema: dbSchema,
        loading: false,
        database: activeDb,
        availableDatabases: availableDbs,
        viewMode,
        layoutMode,
        edgeStyle,
        domainGroups: finalDomainGroups,
        domainRegions: finalDomainRegions,
        aiThinkingSteps: saved?.aiThinkingSteps ?? [],
        aiProvider: saved?.aiProvider ?? null,
        aiCustomPrompt: saved?.aiCustomPrompt ?? state.aiCustomPrompt ?? "",
        aiPromptHistory: saved?.aiPromptHistory ?? state.aiPromptHistory ?? [],
        layoutVersion: state.layoutVersion + 1,
      }));

      // Persist healed or initial layout
      if (!saved || savedHasCollisions) {
        await get().saveLayout();
      }
    } catch (e: any) {
      set({ error: e.message || "Failed to load database schema", loading: false });
    }
  },

  switchDatabase: async (newDatabase) => {
    const { connectionId, dbType } = get();
    if (!connectionId || !dbType) return;
    await get().loadSchema(connectionId, dbType, newDatabase);
  },

  saveLayout: async () => {
    const {
      nodes,
      edges,
      connectionId,
      database,
      layoutMode,
      viewMode,
      edgeStyle,
      domainGroups,
      aiThinkingSteps,
      aiProvider,
      aiCustomPrompt,
      aiPromptHistory,
      unfilteredPositions,
    } = get();
    if (!connectionId) return;

    set({ saving: true });
    try {
      const savedNodes = nodes.map((n) => ({
        id: n.id,
        position: unfilteredPositions?.[n.id] ?? n.position,
        color: n.data?.color as string | undefined,
        domain: n.data?.domain as string | undefined,
      }));

      const virtualEdges = edges
        .filter((e) => e.data?.isVirtual)
        .map((e) => ({
          id: e.id,
          source: e.source,
          sourceHandle: e.sourceHandle!,
          target: e.target,
          targetHandle: e.targetHandle!,
        }));

      const layout: SavedLayout = {
        nodes: savedNodes,
        virtualEdges,
        domains: domainGroups.length > 0 ? domainGroups : undefined,
        layoutMode: normalizeErLayoutMode(layoutMode),
        viewMode: normalizeErViewMode(viewMode),
        edgeStyle: normalizeErEdgeStyle(edgeStyle),
        userArranged: true,
        aiThinkingSteps: aiThinkingSteps.length > 0 ? aiThinkingSteps : undefined,
        aiProvider,
        aiCustomPrompt: aiCustomPrompt.trim() || undefined,
        aiPromptHistory: aiPromptHistory.length > 0 ? aiPromptHistory : undefined,
      };

      await saveErLayout(connectionId, JSON.stringify(layout), database || undefined);
      if (savedRecentlyTimer) {
        clearTimeout(savedRecentlyTimer);
      }
      set({ saving: false, savedRecently: true });
      savedRecentlyTimer = setTimeout(() => {
        savedRecentlyTimer = null;
        set({ savedRecently: false });
      }, 1800);
    } catch (e: any) {
      set({ error: e.message || "Failed to save layout configuration", saving: false });
    }
  },

  onNodesChange: (changes) => {
    set((state) => ({
      nodes: applyNodeChanges(changes, state.nodes),
    }));
  },

  onEdgesChange: (changes) => {
    set((state) => ({
      edges: applyEdgeChanges(changes, state.edges),
    }));
  },

  updateNodePosition: (id, x, y) => {
    set((state) => {
      const nextNodes = state.nodes.map((n) =>
        n.id === id ? { ...n, position: { x, y } } : n
      );
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        state.edges,
        state.viewMode,
        new Set(state.expandedTables),
        state.edgeStyle,
        id
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              nextNodes,
              state.domainGroups,
              state.viewMode,
              new Set(state.expandedTables)
            )
          : state.domainRegions;
      return {
        nodes: nextNodes,
        edges: nextEdges,
        domainRegions: nextRegions,
      };
    });
    get().saveLayout();
  },

  updateNodeColor: (id, color) => {
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === id
          ? {
              ...n,
              data: {
                ...n.data,
                color,
              },
            }
          : n
      ),
    }));
    get().saveLayout();
  },

  setSelectedTableId: (selectedTableId) => set({ selectedTableId }),
  setHoveredTableId: (hoveredTableId) => set({ hoveredTableId }),
  setSelectedEdgeId: (selectedEdgeId) => set({ selectedEdgeId }),

  setLayoutMode: (rawLayoutMode) => {
    const layoutMode = normalizeErLayoutMode(rawLayoutMode, get().layoutMode);
    set({ layoutMode });
    get().resetLayout(layoutMode);
  },

  setViewMode: (rawViewMode) => {
    const viewMode = normalizeErViewMode(rawViewMode, get().viewMode);
    const {
      currentSchema,
      layoutMode: rawLayoutMode,
      expandedTables,
      edges,
      edgeStyle: rawEdgeStyle,
      domainGroups,
    } = get();
    const layoutMode = normalizeErLayoutMode(rawLayoutMode);
    const edgeStyle = normalizeErEdgeStyle(rawEdgeStyle);
    if (!currentSchema) {
      set({ viewMode });
      return;
    }

    if (get().focusedTableId || get().onlyRelatedTables) {
      set({ viewMode });
      applyRelationFilter({
        focusedTableId: get().focusedTableId,
        focusDepth: get().focusDepth,
        onlyRelatedTables: get().onlyRelatedTables,
      });
      get().saveLayout();
      return;
    }

    const tables = Object.values(currentSchema.tables);
    const virtualEdges: VirtualEdgeSpec[] = edges
      .filter((e) => e.data?.isVirtual)
      .map((e) => ({
        id: e.id,
        source: e.source,
        sourceHandle: e.sourceHandle || "",
        target: e.target,
        targetHandle: e.targetHandle || "",
      }));

    const clustered =
      domainGroups.length > 0
        ? computeDomainClusterLayout(tables, domainGroups, {
            mode: layoutMode,
            viewMode,
            expandedTables: new Set(expandedTables),
            virtualEdges,
          })
        : null;

    const newPositions = clustered
      ? clustered.positions
      : computeCleanLayout(tables, {
          mode: layoutMode,
          viewMode,
          expandedTables: new Set(expandedTables),
          virtualEdges,
        });

    set((state) => {
      const nextNodes = state.nodes.map((n) => ({
        ...n,
        position: newPositions[n.id] || n.position,
      }));
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        state.edges,
        viewMode,
        new Set(state.expandedTables),
        edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              nextNodes,
              state.domainGroups,
              viewMode,
              new Set(state.expandedTables)
            )
          : [];
      return {
        viewMode,
        nodes: nextNodes,
        edges: nextEdges,
        domainRegions: nextRegions,
        layoutVersion: state.layoutVersion + 1,
      };
    });
    get().saveLayout();
  },

  setEdgeStyle: (rawEdgeStyle) => {
    const edgeStyle = normalizeErEdgeStyle(rawEdgeStyle, get().edgeStyle);
    set((state) => ({
      edgeStyle,
      edges: resolveOptimalEdgeHandles(
        state.nodes,
        state.edges,
        state.viewMode,
        new Set(state.expandedTables),
        edgeStyle
      ),
    }));
    get().saveLayout();
  },

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  toggleTableExpanded: (tableName) => {
    set((state) => {
      const nextSet = new Set(state.expandedTables);
      if (nextSet.has(tableName)) {
        nextSet.delete(tableName);
      } else {
        nextSet.add(tableName);
      }
      const nextExpanded = [...nextSet];
      const nextEdges = resolveOptimalEdgeHandles(
        state.nodes,
        state.edges,
        state.viewMode,
        nextSet,
        state.edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              state.nodes,
              state.domainGroups,
              state.viewMode,
              nextSet
            )
          : state.domainRegions;
      return {
        expandedTables: nextExpanded,
        edges: nextEdges,
        domainRegions: nextRegions,
      };
    });
  },

  expandAllTables: () => {
    const { currentSchema } = get();
    if (!currentSchema) return;
    const allNames = Object.keys(currentSchema.tables);
    const nextSet = new Set(allNames);
    set((state) => {
      const nextEdges = resolveOptimalEdgeHandles(
        state.nodes,
        state.edges,
        state.viewMode,
        nextSet,
        state.edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              state.nodes,
              state.domainGroups,
              state.viewMode,
              nextSet
            )
          : state.domainRegions;
      return {
        expandedTables: allNames,
        edges: nextEdges,
        domainRegions: nextRegions,
        layoutVersion: state.layoutVersion + 1,
      };
    });
  },

  collapseAllTables: () => {
    const emptySet = new Set<string>();
    set((state) => {
      const nextEdges = resolveOptimalEdgeHandles(
        state.nodes,
        state.edges,
        state.viewMode,
        emptySet,
        state.edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              state.nodes,
              state.domainGroups,
              state.viewMode,
              emptySet
            )
          : state.domainRegions;
      return {
        expandedTables: [],
        edges: nextEdges,
        domainRegions: nextRegions,
        layoutVersion: state.layoutVersion + 1,
      };
    });
  },

  setShowInferredEdges: (showInferredEdges) => {
    set({ showInferredEdges });
  },

  setLowDetailZoom: (lowDetailZoom) => {
    if (get().lowDetailZoom !== lowDetailZoom) {
      set({ lowDetailZoom });
    }
  },

  clearAiNotice: () => {
    set({ aiNotice: null });
  },

  clearDomainGroups: () => {
    set({
      domainGroups: [],
      domainRegions: [],
      aiNotice: null,
    });
    get().resetLayout();
  },

  setAiPanelOpen: (aiPanelOpen) => {
    set({ aiPanelOpen });
  },

  setAiCustomPrompt: (aiCustomPrompt) => {
    set({ aiCustomPrompt });
  },

  setIsFullscreen: (val) => {
    set((state) => ({
      isFullscreen: typeof val === "function" ? val(state.isFullscreen) : val,
    }));
  },

  setIsToolbarCollapsed: (val) => {
    set((state) => ({
      isToolbarCollapsed:
        typeof val === "function" ? val(state.isToolbarCollapsed) : val,
    }));
  },

  setIsMiniMapVisible: (val) => {
    set((state) => ({
      isMiniMapVisible:
        typeof val === "function" ? val(state.isMiniMapVisible) : val,
    }));
  },

  setFocusedTable: (tableId, depth) => {
    const state = get();
    const nextDepth = depth ?? state.focusDepth;
    applyRelationFilter({
      focusedTableId: tableId,
      focusDepth: nextDepth,
      onlyRelatedTables: state.onlyRelatedTables,
    });
  },

  toggleFocusedTable: (tableId) => {
    const state = get();
    const nextTableId = state.focusedTableId === tableId ? null : tableId;
    applyRelationFilter({
      focusedTableId: nextTableId,
      focusDepth: state.focusDepth,
      onlyRelatedTables: state.onlyRelatedTables,
    });
  },

  setFocusDepth: (depth) => {
    const state = get();
    applyRelationFilter({
      focusedTableId: state.focusedTableId,
      focusDepth: depth,
      onlyRelatedTables: state.onlyRelatedTables,
    });
  },

  setOnlyRelatedTables: (onlyRelated) => {
    const state = get();
    applyRelationFilter({
      focusedTableId: state.focusedTableId,
      focusDepth: state.focusDepth,
      onlyRelatedTables: onlyRelated,
    });
  },

  clearRelationFilter: () => {
    const state = get();
    applyRelationFilter({
      focusedTableId: null,
      focusDepth: state.focusDepth,
      onlyRelatedTables: false,
    });
  },

  arrangeWithAi: async (customPromptOverride) => {
    const {
      currentSchema,
      layoutMode,
      viewMode,
      expandedTables,
      edges,
      edgeStyle,
      aiCustomPrompt,
      aiPromptHistory,
    } = get();
    if (!currentSchema) return;

    const tables = Object.values(currentSchema.tables);
    if (tables.length === 0) return;

    const effectivePrompt = (
      customPromptOverride !== undefined ? customPromptOverride : aiCustomPrompt
    ).trim();

    const nextHistory = effectivePrompt
      ? [
          effectivePrompt,
          ...aiPromptHistory.filter((p) => p !== effectivePrompt),
        ].slice(0, 8)
      : aiPromptHistory;

    set({
      aiArranging: true,
      aiPanelOpen: true,
      error: null,
      aiError: null,
      aiNotice: null,
      ...(customPromptOverride !== undefined
        ? { aiCustomPrompt: effectivePrompt }
        : {}),
      aiPromptHistory: nextHistory,
    });

    const virtualEdges: VirtualEdgeSpec[] = edges
      .filter((e) => e.data?.isVirtual)
      .map((e) => ({
        id: e.id,
        source: e.source,
        sourceHandle: e.sourceHandle || "",
        target: e.target,
        targetHandle: e.targetHandle || "",
      }));

    const promptHints = parseErLayoutPromptHints(
      effectivePrompt,
      tables.map((t) => t.name)
    );

    let aiDomains: ErDomainGroup[] | null = null;
    let thinkingSteps: string[] = [];
    let providerLabel: string | null = null;
    let aiErrorMsg: string | null = null;
    let usedAi = false;
    let aiRecLayoutMode: ErLayoutMode | undefined;
    let aiRecViewMode: ErViewMode | undefined;
    let aiRecEdgeStyle: ErEdgeStyle | undefined;

    try {
      const egress = currentEgressPolicy();
      const compactSummary = filterAllowedTables(egress, tables, (t) => t.name).map((t) => ({
        table: t.name,
        pk: t.columns.filter((c) => c.is_pk).map((c) => c.name),
        fk: t.foreignKeys
          .filter((fk) => isTableAllowed(egress, fk.referenced_table))
          .map((fk) => `${fk.columns}->${fk.referenced_table}`),
        cols: t.columns
          .filter((c) => !c.is_pk)
          .slice(0, 8)
          .map((c) => c.name),
      }));

      // Nothing to send when every table is hidden: skip the provider and use the heuristic layout.
      const rawJson =
        compactSummary.length === 0
          ? "{}"
          : effectivePrompt
            ? await aiArrangeErLayout(JSON.stringify(compactSummary), effectivePrompt)
            : await aiArrangeErLayout(JSON.stringify(compactSummary));
      const parsed = JSON.parse(rawJson);
      if (parsed && Array.isArray(parsed.domains) && parsed.domains.length > 0) {
        aiDomains = parsed.domains;
        usedAi = true;
        if (typeof parsed.provider === "string" && parsed.provider.trim()) {
          providerLabel = parsed.provider.trim();
        }
        if (Array.isArray(parsed.thinking_steps) && parsed.thinking_steps.length > 0) {
          thinkingSteps = parsed.thinking_steps.filter(
            (s: unknown): s is string => typeof s === "string" && s.trim().length > 0
          );
        } else if (Array.isArray(parsed.thinking) && parsed.thinking.length > 0) {
          thinkingSteps = parsed.thinking.filter(
            (s: unknown): s is string => typeof s === "string" && s.trim().length > 0
          );
        } else if (typeof parsed.thinking === "string" && parsed.thinking.trim()) {
          thinkingSteps = parsed.thinking
            .split("\n")
            .map((l: string) => l.trim())
            .filter(Boolean);
        }

        const rawLm = parsed.recommended_layout_mode || parsed.layout_mode;
        if (rawLm) {
          aiRecLayoutMode = normalizeErLayoutMode(
            rawLm,
            promptHints.layoutMode ?? layoutMode
          );
        }
        const rawVm = parsed.recommended_view_mode || parsed.view_mode;
        if (rawVm) {
          aiRecViewMode = normalizeErViewMode(
            rawVm,
            promptHints.viewMode ?? viewMode
          );
        }
        const rawEs = parsed.recommended_edge_style || parsed.edge_style;
        if (rawEs) {
          aiRecEdgeStyle = normalizeErEdgeStyle(
            rawEs,
            promptHints.edgeStyle ?? edgeStyle
          );
        }
      }
    } catch (err: any) {
      aiErrorMsg =
        err instanceof Error
          ? err.message
          : typeof err === "string"
          ? err
          : err?.message || String(err);
      console.warn("AI layout arrange error:", aiErrorMsg);
    }

    const nextLayoutMode: ErLayoutMode = normalizeErLayoutMode(
      aiRecLayoutMode ?? promptHints.layoutMode ?? layoutMode
    );
    const nextViewMode: ErViewMode = normalizeErViewMode(
      aiRecViewMode ?? promptHints.viewMode ?? viewMode
    );
    const nextEdgeStyle: ErEdgeStyle = normalizeErEdgeStyle(
      aiRecEdgeStyle ?? promptHints.edgeStyle ?? edgeStyle
    );

    const rawDomains =
      aiDomains && aiDomains.length > 0
        ? aiDomains
        : buildHeuristicDomains(tables, virtualEdges, effectivePrompt);

    const clustered = computeDomainClusterLayout(tables, rawDomains, {
      mode: nextLayoutMode,
      viewMode: nextViewMode,
      expandedTables: new Set(expandedTables),
      virtualEdges,
      inferImplicitRelations: true,
    });

    if (thinkingSteps.length === 0) {
      thinkingSteps = clustered.domains.map(
        (d) =>
          `${d.name} (${d.tables.length} tables): ${
            d.reason || d.tables.slice(0, 6).join(" → ")
          }`
      );
      if (effectivePrompt && !usedAi) {
        thinkingSteps.unshift(`Prompt applied: "${effectivePrompt}"`);
      }
    }

    set((state) => {
      const nextNodes = state.nodes.map((n) => ({
        ...n,
        position: clustered.positions[n.id] || n.position,
        data: {
          ...n.data,
          color: clustered.nodeColors[n.id] || n.data?.color,
          domain: clustered.nodeDomains[n.id] || n.data?.domain,
        },
      }));
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        state.edges,
        nextViewMode,
        new Set(state.expandedTables),
        nextEdgeStyle
      );
      return {
        aiArranging: false,
        layoutMode: nextLayoutMode,
        viewMode: nextViewMode,
        edgeStyle: nextEdgeStyle,
        nodes: nextNodes,
        edges: nextEdges,
        domainGroups: clustered.domains,
        domainRegions: clustered.domainRegions,
        aiThinkingSteps: thinkingSteps,
        aiProvider: usedAi ? providerLabel || "AI Architect" : null,
        aiError: aiErrorMsg,
        aiNotice: {
          type: usedAi ? "ai" : "fallback",
          domainCount: clustered.domains.length,
        },
        layoutVersion: state.layoutVersion + 1,
      };
    });

    await get().saveLayout();
  },

  addTable: (name) => {
    const { currentSchema, nodes } = get();
    if (!currentSchema || currentSchema.tables[name]) return;

    const newTable: TableSchema = {
      name,
      columns: [{ name: "id", data_type: "INT", nullable: false, is_pk: true }],
      foreignKeys: [],
      indexes: [{ name: `pk_${name}`, columns: "id", is_unique: true, index_type: "PRIMARY" }],
    };

    const updatedSchema = {
      ...currentSchema,
      tables: {
        ...currentSchema.tables,
        [name]: newTable,
      },
    };

    // Place node to the right or below existing nodes without overlapping
    let x = 100;
    let y = 100;
    if (nodes.length > 0) {
      const maxX = Math.max(...nodes.map((n) => n.position.x));
      const topAtMaxX = nodes
        .filter((n) => Math.abs(n.position.x - maxX) < 200)
        .reduce((minY, n) => Math.min(minY, n.position.y), 60);
      x = maxX + 420;
      y = topAtMaxX;
    }

    const newNode: Node = {
      id: name,
      type: "tableNode",
      position: { x, y },
      data: {
        tableSchema: newTable,
        color: "#10b981", // Emerald-500 for newly created tables
      },
    };

    set((state) => ({
      currentSchema: updatedSchema,
      nodes: [...state.nodes, newNode],
      selectedTableId: name,
    }));
    get().saveLayout();
  },

  deleteTable: (name) => {
    const { currentSchema } = get();
    if (!currentSchema) return;

    const updatedTables = { ...currentSchema.tables };
    delete updatedTables[name];

    // Remove foreign keys pointing to this table in other tables
    for (const [tName, table] of Object.entries(updatedTables)) {
      const filteredFks = table.foreignKeys.filter((fk) => fk.referenced_table !== name);
      if (filteredFks.length !== table.foreignKeys.length) {
        updatedTables[tName] = {
          ...table,
          foreignKeys: filteredFks,
        };
      }
    }

    const updatedSchema = {
      ...currentSchema,
      tables: updatedTables,
    };

    set((state) => ({
      currentSchema: updatedSchema,
      nodes: state.nodes.filter((n) => n.id !== name),
      edges: state.edges.filter((e) => e.source !== name && e.target !== name),
      selectedTableId: state.selectedTableId === name ? null : state.selectedTableId,
      focusedTableId: state.focusedTableId === name ? null : state.focusedTableId,
    }));
    get().saveLayout();
  },

  updateTable: (oldName, updated, explicitRenamedCols) => {
    const { currentSchema, edges, viewMode, expandedTables, edgeStyle } = get();
    if (!currentSchema) return;

    const oldTable = currentSchema.tables[oldName];
    const renamedCols = new Map<string, string>(explicitRenamedCols);
    if (!explicitRenamedCols && oldTable && oldTable.columns.length === updated.columns.length) {
      oldTable.columns.forEach((oldCol, idx) => {
        const newCol = updated.columns[idx];
        if (oldCol.name !== newCol.name) {
          renamedCols.set(oldCol.name, newCol.name);
        }
      });
    }

    const validColNames = new Set(updated.columns.map((c) => c.name));
    const normalizedUpdated: TableSchema = {
      ...updated,
      foreignKeys: updated.foreignKeys
        .map((fk) => ({
          ...fk,
          columns:
            renamedCols.size > 0
              ? fk.columns
                  .split(",")
                  .map((c) => renamedCols.get(c.trim()) ?? c.trim())
                  .join(", ")
              : fk.columns,
        }))
        .filter((fk) =>
          fk.columns
            .split(",")
            .map((c) => c.trim())
            .every((c) => validColNames.has(c))
        ),
    };

    const updatedTables = { ...currentSchema.tables };
    delete updatedTables[oldName];
    updatedTables[normalizedUpdated.name] = normalizedUpdated;

    if (oldName !== normalizedUpdated.name || renamedCols.size > 0) {
      for (const [tName, table] of Object.entries(updatedTables)) {
        const mappedFks = table.foreignKeys.map((fk) => {
          if (fk.referenced_table === oldName || fk.referenced_table === normalizedUpdated.name) {
            return {
              ...fk,
              referenced_table: normalizedUpdated.name,
              referenced_columns:
                renamedCols.size > 0
                  ? fk.referenced_columns
                      .split(",")
                      .map((c) => renamedCols.get(c.trim()) ?? c.trim())
                      .join(", ")
                  : fk.referenced_columns,
            };
          }
          return fk;
        });
        updatedTables[tName] = {
          ...table,
          foreignKeys: mappedFks,
        };
      }
    }

    const finalUpdatedTable = updatedTables[normalizedUpdated.name];

    const updatedSchema = {
      ...currentSchema,
      tables: updatedTables,
    };

    const updatedNodes = get().nodes.map((n) => {
      if (n.id === oldName) {
        return {
          ...n,
          id: finalUpdatedTable.name,
          data: {
            ...n.data,
            tableSchema: finalUpdatedTable,
          },
        };
      }
      if (updatedTables[n.id] && updatedTables[n.id] !== currentSchema.tables[n.id]) {
        return {
          ...n,
          data: {
            ...n.data,
            tableSchema: updatedTables[n.id],
          },
        };
      }
      return n;
    });

    const updatedEdges = edges
      .map((e) => {
        const nextEdge = { ...e, data: { ...e.data } };
        if (e.source === oldName) {
          nextEdge.source = finalUpdatedTable.name;
          const srcCol =
            (e.data?.sourceCol as string | undefined) ||
            extractColumnFromHandle(e.sourceHandle);
          const newSrcCol = renamedCols.get(srcCol) ?? srcCol;
          nextEdge.data.sourceCol = newSrcCol;
          nextEdge.sourceHandle = `${newSrcCol}-right`;
        }
        if (e.target === oldName) {
          nextEdge.target = finalUpdatedTable.name;
          const tgtCol =
            (e.data?.targetCol as string | undefined) ||
            extractColumnFromHandle(e.targetHandle);
          const newTgtCol = renamedCols.get(tgtCol) ?? tgtCol;
          nextEdge.data.targetCol = newTgtCol;
          nextEdge.targetHandle = `${newTgtCol}-left`;
        }
        return nextEdge;
      })
      .filter((e) => {
        // Drop edges whose source column was deleted from the updated table
        if (e.source === finalUpdatedTable.name) {
          const srcCol =
            (e.data?.sourceCol as string | undefined) ||
            extractColumnFromHandle(e.sourceHandle);
          if (srcCol && !validColNames.has(srcCol)) return false;
        }
        if (e.target === finalUpdatedTable.name) {
          const tgtCol =
            (e.data?.targetCol as string | undefined) ||
            extractColumnFromHandle(e.targetHandle);
          if (tgtCol && !validColNames.has(tgtCol)) return false;
        }
        return true;
      });

    const routedEdges = resolveOptimalEdgeHandles(
      updatedNodes,
      updatedEdges,
      viewMode,
      new Set(expandedTables),
      edgeStyle
    );

    set({
      currentSchema: updatedSchema,
      nodes: updatedNodes,
      edges: routedEdges,
      selectedTableId:
        get().selectedTableId === oldName ? finalUpdatedTable.name : get().selectedTableId,
    });
    get().saveLayout();
  },

  addEdgeConnection: (sourceTable, sourceCol, targetTable, targetCol) => {
    const { currentSchema, dbType, viewMode, expandedTables, edgeStyle } = get();
    if (!currentSchema) return;

    const cleanSourceCol = extractColumnFromHandle(sourceCol) || sourceCol;
    const cleanTargetCol = extractColumnFromHandle(targetCol) || targetCol;

    const sourceTableSchema = currentSchema.tables[sourceTable];
    const targetTableSchema = currentSchema.tables[targetTable];
    if (!sourceTableSchema || !targetTableSchema) return;

    const fkName = `fk_${sourceTable}_${cleanSourceCol}`;
    const isMongo = dbType === "mongodb";

    const updatedSchema: DbSchema = {
      ...currentSchema,
      tables: { ...currentSchema.tables },
    };

    if (!isMongo) {
      const newFk: ForeignKeyInfo = {
        name: fkName,
        columns: cleanSourceCol,
        referenced_table: targetTable,
        referenced_columns: cleanTargetCol,
        on_update: "CASCADE",
        on_delete: "SET NULL",
      };

      updatedSchema.tables[sourceTable] = {
        ...sourceTableSchema,
        foreignKeys: [...sourceTableSchema.foreignKeys, newFk],
      };
    }

    const newEdge = buildStyledEdge({
      id: `fk-${sourceTable}-${cleanSourceCol}-${targetTable}-${cleanTargetCol}`,
      source: sourceTable,
      sourceCol: cleanSourceCol,
      target: targetTable,
      targetCol: cleanTargetCol,
      isVirtual: isMongo,
      animated: true,
      fkName,
      onUpdate: "CASCADE",
      onDelete: "SET NULL",
    });

    set((state) => {
      const nextNodes = state.nodes.map((n) =>
        n.id === sourceTable && !isMongo
          ? {
              ...n,
              data: {
                ...n.data,
                tableSchema: updatedSchema.tables[sourceTable],
              },
            }
          : n
      );
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        [...state.edges.filter((e) => e.id !== newEdge.id), newEdge],
        viewMode,
        new Set(expandedTables),
        edgeStyle
      );
      return {
        currentSchema: updatedSchema,
        edges: nextEdges,
        nodes: nextNodes,
      };
    });
    get().saveLayout();
  },

  deleteEdgeConnection: (edgeId) => {
    const { currentSchema, edges, dbType } = get();
    if (!currentSchema) return;

    const edge = edges.find((e) => e.id === edgeId);
    if (!edge) return;

    const updatedSchema: DbSchema = {
      ...currentSchema,
      tables: { ...currentSchema.tables },
    };
    const isVirtualOrInferred =
      dbType === "mongodb" || edge.data?.isVirtual || edge.data?.isInferred;

    if (!isVirtualOrInferred) {
      const sourceTable = edge.source;
      const sourceTableSchema = currentSchema.tables[sourceTable];

      if (sourceTableSchema) {
        const sourceCol =
          (edge.data?.sourceCol as string | undefined) ||
          extractColumnFromHandle(edge.sourceHandle);
        const targetTable = edge.target;

        const filteredFks = sourceTableSchema.foreignKeys.filter(
          (fk) =>
            !(
              fk.columns
                .split(",")
                .map((c) => c.trim())
                .includes(sourceCol) && fk.referenced_table === targetTable
            )
        );

        updatedSchema.tables[sourceTable] = {
          ...sourceTableSchema,
          foreignKeys: filteredFks,
        };
      }
    }

    set((state) => ({
      currentSchema: updatedSchema,
      edges: state.edges.filter((e) => e.id !== edgeId),
      selectedEdgeId: state.selectedEdgeId === edgeId ? null : state.selectedEdgeId,
      nodes: state.nodes.map((n) =>
        n.id === edge.source && !isVirtualOrInferred
          ? {
              ...n,
              data: {
                ...n.data,
                tableSchema: updatedSchema.tables[edge.source],
              },
            }
          : n
      ),
    }));
    get().saveLayout();
  },

  resetLayout: (modeOverride) => {
    const {
      currentSchema,
      layoutMode,
      viewMode,
      expandedTables,
      edges,
      edgeStyle,
      domainGroups,
    } = get();
    if (!currentSchema) return;

    const activeMode = normalizeErLayoutMode(modeOverride ?? layoutMode);
    const normalizedViewMode = normalizeErViewMode(viewMode);
    const normalizedEdgeStyle = normalizeErEdgeStyle(edgeStyle);

    if (get().focusedTableId || get().onlyRelatedTables) {
      set({
        layoutMode: activeMode,
        viewMode: normalizedViewMode,
        edgeStyle: normalizedEdgeStyle,
      });
      applyRelationFilter({
        focusedTableId: get().focusedTableId,
        focusDepth: get().focusDepth,
        onlyRelatedTables: get().onlyRelatedTables,
      });
      get().saveLayout();
      return;
    }

    const tables = Object.values(currentSchema.tables);

    const virtualEdges: VirtualEdgeSpec[] = edges
      .filter((e) => e.data?.isVirtual)
      .map((e) => ({
        id: e.id,
        source: e.source,
        sourceHandle: e.sourceHandle || "",
        target: e.target,
        targetHandle: e.targetHandle || "",
      }));

    const clustered =
      domainGroups.length > 0
        ? computeDomainClusterLayout(tables, domainGroups, {
            mode: activeMode,
            viewMode: normalizedViewMode,
            expandedTables: new Set(expandedTables),
            virtualEdges,
            inferImplicitRelations: true,
          })
        : null;

    const newPositions = clustered
      ? clustered.positions
      : computeCleanLayout(tables, {
          mode: activeMode,
          viewMode: normalizedViewMode,
          expandedTables: new Set(expandedTables),
          virtualEdges,
          inferImplicitRelations: true,
        });

    set((state) => {
      const nextNodes = state.nodes.map((n) => ({
        ...n,
        position: newPositions[n.id] || { x: 80, y: 80 },
      }));
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        state.edges,
        normalizedViewMode,
        new Set(state.expandedTables),
        normalizedEdgeStyle
      );
      return {
        layoutMode: activeMode,
        viewMode: normalizedViewMode,
        edgeStyle: normalizedEdgeStyle,
        nodes: nextNodes,
        edges: nextEdges,
        domainGroups: clustered ? clustered.domains : [],
        domainRegions: clustered ? clustered.domainRegions : [],
        layoutVersion: state.layoutVersion + 1,
      };
    });
    get().saveLayout();
  },
  };
};

export const useErStoreGlobal = create<ErState>(erStoreCreator);
export const createErStore = () => createStore<ErState>(erStoreCreator);
export const ErStoreContext = createContext<ReturnType<typeof createErStore> | null>(null);

export function ErStoreProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<ReturnType<typeof createErStore>>(null);
  if (!storeRef.current) {
    storeRef.current = createErStore();
  }
  return createElement(ErStoreContext.Provider, { value: storeRef.current }, children);
}

export function useErStore<T = ErState>(selector?: (state: ErState) => T): T {
  const scopedStore = useContext(ErStoreContext);
  // The global zustand hook also exposes the store API, so a single unconditional
  // useStore call serves both the scoped (provider) and global (fallback) cases.
  const store = scopedStore ?? (useErStoreGlobal as unknown as StoreApi<ErState>);
  return useStore(store, selector ? selector : ((s) => s as any));
}
