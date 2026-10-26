import type { Edge } from "@xyflow/react";
import type { TableSchema } from "./erStore";
import {
  computeCleanLayout,
  extractColumnFromHandle,
  type ErLayoutMode,
  type ErViewMode,
  type VirtualEdgeSpec,
} from "./erLayout";

export type ErRelationFocusDepth = 1 | "all";

export interface RelationFilterOptions {
  focusedTableId?: string | null;
  focusDepth?: ErRelationFocusDepth;
  onlyRelatedTables?: boolean;
}

/**
 * Computes the set of visible table names based on relation filter state:
 * - When `focusedTableId` is set: includes `focusedTableId` and either its 1-hop neighbors (`focusDepth === 1`)
 *   or its entire connected component (`focusDepth === "all"`).
 * - When `onlyRelatedTables` is true (without `focusedTableId`): includes all tables that participate
 *   in at least one relationship edge, excluding standalone/isolated tables.
 * - Otherwise: returns all table names.
 */
export function getRelatedTableNames(
  tableNames: string[],
  edges: Pick<Edge, "source" | "target">[],
  options: RelationFilterOptions
): Set<string> {
  const validSet = new Set(tableNames);
  const { focusedTableId, focusDepth = 1, onlyRelatedTables = false } = options;

  const adj = new Map<string, Set<string>>();
  const tablesWithAnyEdge = new Set<string>();
  for (const name of tableNames) {
    adj.set(name, new Set());
  }

  for (const e of edges) {
    if (!validSet.has(e.source) || !validSet.has(e.target)) continue;
    tablesWithAnyEdge.add(e.source);
    tablesWithAnyEdge.add(e.target);
    if (e.source !== e.target) {
      adj.get(e.source)?.add(e.target);
      adj.get(e.target)?.add(e.source);
    }
  }

  if (focusedTableId && validSet.has(focusedTableId)) {
    const result = new Set<string>([focusedTableId]);
    if (focusDepth === 1) {
      for (const nbr of adj.get(focusedTableId) || []) {
        result.add(nbr);
      }
      return result;
    }

    const queue = [focusedTableId];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const nbr of adj.get(curr) || []) {
        if (!result.has(nbr)) {
          result.add(nbr);
          queue.push(nbr);
        }
      }
    }
    return result;
  }

  if (onlyRelatedTables) {
    return tablesWithAnyEdge;
  }

  return validSet;
}

/**
 * Re-computes a zero-overlap layout specifically for the visible subset of related tables.
 */
export function computeFocusedSubgraphLayout(params: {
  tablesByName: Record<string, TableSchema>;
  visibleTableNames: Set<string>;
  edges: Edge[];
  layoutMode: ErLayoutMode;
  viewMode: ErViewMode;
  expandedTables: Set<string>;
  showInferredEdges: boolean;
  focusedTableId?: string | null;
}): Record<string, { x: number; y: number }> {
  const {
    tablesByName,
    visibleTableNames,
    edges,
    layoutMode,
    viewMode,
    expandedTables,
    showInferredEdges,
    focusedTableId,
  } = params;

  const subsetTables: TableSchema[] = [];
  for (const name of visibleTableNames) {
    const schema = tablesByName[name];
    if (!schema) continue;
    subsetTables.push({
      ...schema,
      foreignKeys: (schema.foreignKeys || []).filter((fk) =>
        visibleTableNames.has(fk.referenced_table)
      ),
    });
  }

  if (subsetTables.length === 0) return {};

  const virtualEdges: VirtualEdgeSpec[] = edges
    .filter(
      (e) =>
        (e.data?.isVirtual || e.data?.isInferred) &&
        visibleTableNames.has(e.source) &&
        visibleTableNames.has(e.target)
    )
    .map((e) => ({
      id: e.id,
      source: e.source,
      sourceHandle:
        e.sourceHandle ||
        `${(e.data?.sourceCol as string) || extractColumnFromHandle(e.sourceHandle)}-right`,
      target: e.target,
      targetHandle:
        e.targetHandle ||
        `${(e.data?.targetCol as string) || extractColumnFromHandle(e.targetHandle)}-left`,
    }));

  return computeFocusedCleanPositions(subsetTables, {
    mode: layoutMode,
    viewMode,
    expandedTables,
    virtualEdges,
    inferImplicitRelations: showInferredEdges,
    focusTableId: focusedTableId ?? null,
  });
}

function computeFocusedCleanPositions(
  subsetTables: TableSchema[],
  options: Parameters<typeof computeCleanLayout>[1]
): Record<string, { x: number; y: number }> {
  return computeCleanLayout(subsetTables, options);
}
