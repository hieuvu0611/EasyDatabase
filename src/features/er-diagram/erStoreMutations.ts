import type { StateCreator } from "zustand";
import type { Node } from "@xyflow/react";
import type { ForeignKeyInfo } from "../../shared/types";
import { aiArrangeErLayout } from "./erApi";
import { currentEgressPolicy, filterAllowedTables, isTableAllowed } from "../../lib/egressPolicy";
import {
  buildHeuristicDomains,
  computeCleanLayout,
  computeDomainClusterLayout,
  extractColumnFromHandle,
  normalizeErEdgeStyle,
  normalizeErLayoutMode,
  normalizeErViewMode,
  parseErLayoutPromptHints,
  resolveOptimalEdgeHandles,
  type ErDomainGroup,
  type ErEdgeStyle,
  type ErLayoutMode,
  type ErViewMode,
  type VirtualEdgeSpec,
} from "./erLayout";
import {
  buildStyledEdge,
  type DbSchema,
  type ErState,
  type TableSchema,
} from "./erStoreHelpers";

type SetFn = Parameters<StateCreator<ErState>>[0];
type GetFn = Parameters<StateCreator<ErState>>[1];

export function createErMutationActions(
  set: SetFn,
  get: GetFn
): Pick<
  ErState,
  | "arrangeWithAi"
  | "addTable"
  | "deleteTable"
  | "updateTable"
  | "addEdgeConnection"
  | "deleteEdgeConnection"
  | "resetLayout"
> {
  return {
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
      selectedTableId: null,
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
      aiPanelOpen: false,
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

    const removedEdgeIds = new Set<string>([edgeId]);
    if (!isVirtualOrInferred) {
      const sourceTable = edge.source;
      const sourceTableSchema = currentSchema.tables[sourceTable];

      if (sourceTableSchema) {
        const sourceCol =
          (edge.data?.sourceCol as string | undefined) ||
          extractColumnFromHandle(edge.sourceHandle);
        const targetTable = edge.target;

        const removedFkCols = new Set<string>();
        const filteredFks = sourceTableSchema.foreignKeys.filter((fk) => {
          const cols = fk.columns.split(",").map((c) => c.trim());
          const matches = cols.includes(sourceCol) && fk.referenced_table === targetTable;
          if (matches) {
            cols.forEach((c) => removedFkCols.add(c));
          }
          return !matches;
        });

        if (removedFkCols.size > 0) {
          edges.forEach((candidate) => {
            if (candidate.source !== sourceTable || candidate.target !== targetTable) return;
            const col =
              (candidate.data?.sourceCol as string | undefined) ||
              extractColumnFromHandle(candidate.sourceHandle);
            if (col && removedFkCols.has(col)) {
              removedEdgeIds.add(candidate.id);
            }
          });
        }

        updatedSchema.tables[sourceTable] = {
          ...sourceTableSchema,
          foreignKeys: filteredFks,
        };
      }
    }

    set((state) => ({
      currentSchema: updatedSchema,
      edges: state.edges.filter((e) => !removedEdgeIds.has(e.id)),
      selectedEdgeId:
        state.selectedEdgeId && removedEdgeIds.has(state.selectedEdgeId)
          ? null
          : state.selectedEdgeId,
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
      get().setFocusedTable(get().focusedTableId);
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
}
