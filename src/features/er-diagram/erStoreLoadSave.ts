import type { StateCreator } from "zustand";
import type { Node, Edge } from "@xyflow/react";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo } from "../../shared/types";
import {
  describeTable,
  describeSchema,
  listAllForeignKeys,
  listDatabases,
  listForeignKeys,
  listIndexes,
  listTables,
} from "../explorer/schemaApi";
import { loadErLayout, saveErLayout } from "./erApi";
import {
  computeCleanLayout,
  computeDomainClusterLayout,
  computeDomainRegionsFromNodes,
  extractColumnFromHandle,
  hasLayoutCollisions,
  inferImplicitRelationsFromSchema,
  normalizeErEdgeStyle,
  normalizeErLayoutMode,
  normalizeErViewMode,
  resolveOptimalEdgeHandles,
  type ErDomainGroup,
  type ErEdgeStyle,
  type ErLayoutMode,
  type ErViewMode,
  type VirtualEdgeSpec,
} from "./erLayout";
import {
  buildStyledEdge,
  getDefaultTableColor,
  type DbSchema,
  type ErState,
  type SavedLayout,
  type TableSchema,
} from "./erStoreHelpers";

type SetFn = Parameters<StateCreator<ErState>>[0];
type GetFn = Parameters<StateCreator<ErState>>[1];

export function createErLoadSaveActions(
  set: SetFn,
  get: GetFn,
  timerRef: { current: ReturnType<typeof setTimeout> | null }
): Pick<ErState, "loadSchema" | "switchDatabase" | "saveLayout"> {
  return {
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

      const activeNamespace = activeDb || undefined;

      // 1. Fetch tables, columns, and foreign keys in bulk when relational
      let schemaTables: { table_name: string; columns: ColumnInfo[] }[] = [];
      let bulkFksMap: Record<string, ForeignKeyInfo[]> | null = null;
      const isRelational = dbType === "postgres" || dbType === "mysql";

      if (isRelational) {
        const fetchBulkFks = async (): Promise<Record<string, ForeignKeyInfo[]> | null> => {
          try {
            if (typeof listAllForeignKeys === "function") {
              const res = await listAllForeignKeys(connId, activeNamespace);
              if (res && typeof res === "object") return res;
            }
          } catch {
            // Fallback to per-table listForeignKeys if bulk call is unavailable
          }
          return null;
        };

        const [schemaRes, fksRes] = await Promise.all([
          describeSchema(connId, activeNamespace).catch((err) => {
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
          : await listTables(connId, activeNamespace);

      // If MongoDB returned 0 collections on the initial DB and other DBs exist, try finding a non-empty DB
      if (!database && tableInfos.length === 0 && availableDbs.length > 1 && dbType === "mongodb") {
        for (const candidateDb of availableDbs) {
          if (candidateDb === activeDb) continue;
          try {
            const candidateTables = await listTables(connId, candidateDb);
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

      const finalNamespace = activeDb || undefined;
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
                : describeTable(connId, info.name, finalNamespace).then(
                    (v) => ({ status: "fulfilled" as const, value: v }),
                    (e) => ({ status: "rejected" as const, reason: e })
                  );

            const indexesPromise = shouldFetchIndexes
              ? listIndexes(connId, info.name, finalNamespace).then(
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
              : listForeignKeys(connId, info.name, finalNamespace).then(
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
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      set({ saving: false, savedRecently: true });
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        set({ savedRecently: false });
      }, 1800);
    } catch (e: any) {
      set({ error: e.message || "Failed to save layout configuration", saving: false });
    }
  },
  };
}
