import type { Edge, Node } from "@xyflow/react";
import type { ColumnInfo } from "../../shared/types";
import type { TableSchema } from "./erStore";

export type ErLayoutMode = "hierarchical" | "grid" | "radial";
export type ErViewMode = "all" | "keys" | "compact";
export type ErEdgeStyle = "smoothstep" | "bezier" | "straight";

export function normalizeErLayoutMode(
  raw: unknown,
  fallback: ErLayoutMode = "hierarchical"
): ErLayoutMode {
  if (typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (
    v === "hierarchical" ||
    v === "flow" ||
    v === "tiers" ||
    v === "left-to-right" ||
    v === "left_to_right" ||
    v === "left to right" ||
    v === "dag" ||
    v === "phân cấp" ||
    v === "phân cấp (dag)"
  ) {
    return "hierarchical";
  }
  if (
    v === "grid" ||
    v === "compact-grid" ||
    v === "compact grid" ||
    v === "compact_grid" ||
    v === "masonry" ||
    v === "lưới gọn"
  ) {
    return "grid";
  }
  if (
    v === "radial" ||
    v === "hub" ||
    v === "hub & spoke" ||
    v === "hub-and-spoke" ||
    v === "hub_and_spoke" ||
    v === "spoke" ||
    v === "tâm & nhánh" ||
    v === "tâm vệ tinh"
  ) {
    return "radial";
  }
  return fallback;
}

export function normalizeErViewMode(
  raw: unknown,
  fallback: ErViewMode = "all"
): ErViewMode {
  if (typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (v === "all" || v === "full" || v === "tất cả") {
    return "all";
  }
  if (v === "keys" || v === "pk" || v === "key" || v === "khóa") {
    return "keys";
  }
  if (v === "compact" || v === "minimal" || v === "thu gọn") {
    return "compact";
  }
  return fallback;
}

export function normalizeErEdgeStyle(
  raw: unknown,
  fallback: ErEdgeStyle = "smoothstep"
): ErEdgeStyle {
  if (typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (
    v === "smoothstep" ||
    v === "orthogonal" ||
    v === "smooth" ||
    v === "vuông góc"
  ) {
    return "smoothstep";
  }
  if (
    v === "bezier" ||
    v === "curved" ||
    v === "curve" ||
    v === "cong" ||
    v === "đường cong"
  ) {
    return "bezier";
  }
  if (
    v === "straight" ||
    v === "line" ||
    v === "direct" ||
    v === "thẳng" ||
    v === "đường thẳng"
  ) {
    return "straight";
  }
  return fallback;
}

export interface ErDomainGroup {
  name: string;
  color: string;
  tables: string[];
  reason?: string;
  table_tiers?: Record<string, number>;
}

export interface ErDomainRegion {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  tableCount: number;
  reason?: string;
}

export interface VirtualEdgeSpec {
  id?: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}

export interface LayoutOptions {
  mode?: ErLayoutMode;
  viewMode?: ErViewMode;
  expandedTables?: Set<string>;
  virtualEdges?: VirtualEdgeSpec[];
  inferImplicitRelations?: boolean;
  focusTableId?: string | null;
}

export const DEFAULT_VISIBLE_COLS = 10;
export const NODE_MIN_WIDTH = 280;
export const NODE_MAX_WIDTH = 340;
const HEADER_HEIGHT = 48;
const ROW_HEIGHT = 28;
const FOOTER_HEIGHT = 34;
const COMPACT_HEIGHT = 76;
const COL_GAP = 140;
const ROW_GAP = 48;
const COMPONENT_GAP = 96;
const CANVAS_ORIGIN_X = 60;
const CANVAS_ORIGIN_Y = 60;

/**
 * Normalizes verbose SQL/database data types into concise, readable labels
 * while keeping semantic precision (e.g. `character varying(255)` -> `varchar(255)`).
 */
export function formatColumnType(rawType: string): string {
  const t = (rawType || "").trim();
  if (!t) return "unknown";
  const lower = t.toLowerCase();

  return lower
    .replace(/^character varying\b/, "varchar")
    .replace(/^character\b/, "char")
    .replace(/^timestamp without time zone\b/, "timestamp")
    .replace(/^timestamp with time zone\b/, "timestamptz")
    .replace(/^time without time zone\b/, "time")
    .replace(/^time with time zone\b/, "timetz")
    .replace(/^double precision\b/, "float8")
    .replace(/^integer\b/, "int")
    .replace(/^smallint\b/, "int2")
    .replace(/^boolean\b/, "bool")
    .replace(/\bunsigned\b/, "u");
}

export interface TableColumnAnalysis {
  orderedColumns: ColumnInfo[];
  visibleColumns: ColumnInfo[];
  hiddenCount: number;
  fkColumns: Set<string>;
  fkTargetsByCol: Map<string, { table: string; column: string }[]>;
  uniqueColumns: Set<string>;
  indexedColumns: Set<string>;
}

/**
 * Orders columns so PKs and FKs appear first (keeping relationship handles near the top
 * of each card and always visible when collapsed), and filters according to `viewMode`.
 */
export function analyzeTableColumns(
  table: TableSchema,
  viewMode: ErViewMode = "all",
  isExpanded = false,
  extraFkCols?: Set<string>
): TableColumnAnalysis {
  const columns = table.columns || [];
  const fkColumns = new Set<string>(extraFkCols);
  const fkTargetsByCol = new Map<string, { table: string; column: string }[]>();

  for (const fk of table.foreignKeys || []) {
    const localCols = fk.columns.split(",").map((c) => c.trim()).filter(Boolean);
    const refCols = fk.referenced_columns.split(",").map((c) => c.trim()).filter(Boolean);
    localCols.forEach((col, i) => {
      fkColumns.add(col);
      const list = fkTargetsByCol.get(col) || [];
      list.push({
        table: fk.referenced_table,
        column: refCols[i] || refCols[0] || "id",
      });
      fkTargetsByCol.set(col, list);
    });
  }

  const uniqueColumns = new Set<string>();
  const indexedColumns = new Set<string>();
  for (const idx of table.indexes || []) {
    const rawCols = idx.columns
      .replace(/^.*\((.*)\).*$/, "$1")
      .split(",")
      .map((c) => c.trim().replace(/^["`]|["`]$/g, ""))
      .filter(Boolean);
    for (const colName of rawCols) {
      indexedColumns.add(colName);
      if (idx.is_unique && idx.index_type.toUpperCase() !== "PRIMARY") {
        uniqueColumns.add(colName);
      }
    }
  }

  // Sort priority: PK (0) -> FK (1) -> Unique (2) -> Regular (3), preserving original index on ties
  const indexedWithOrder = columns.map((col, idx) => {
    const priority = col.is_pk
      ? 0
      : fkColumns.has(col.name)
      ? 1
      : uniqueColumns.has(col.name)
      ? 2
      : 3;
    return { col, idx, priority };
  });

  indexedWithOrder.sort((a, b) => a.priority - b.priority || a.idx - b.idx);
  const orderedColumns = indexedWithOrder.map((item) => item.col);

  if (viewMode === "compact") {
    return {
      orderedColumns,
      visibleColumns: [],
      hiddenCount: orderedColumns.length,
      fkColumns,
      fkTargetsByCol,
      uniqueColumns,
      indexedColumns,
    };
  }

  if (viewMode === "keys") {
    const keyCols = orderedColumns.filter(
      (c) => c.is_pk || fkColumns.has(c.name) || uniqueColumns.has(c.name)
    );
    const fallbackCols = keyCols.length > 0 ? keyCols : orderedColumns.slice(0, 3);
    return {
      orderedColumns,
      visibleColumns: fallbackCols,
      hiddenCount: Math.max(0, orderedColumns.length - fallbackCols.length),
      fkColumns,
      fkTargetsByCol,
      uniqueColumns,
      indexedColumns,
    };
  }

  // viewMode === "all"
  const keyCount = orderedColumns.filter((c) => c.is_pk || fkColumns.has(c.name)).length;
  const maxCollapsed = Math.max(DEFAULT_VISIBLE_COLS, keyCount);

  if (!isExpanded && orderedColumns.length > maxCollapsed) {
    const visible = orderedColumns.slice(0, maxCollapsed);
    return {
      orderedColumns,
      visibleColumns: visible,
      hiddenCount: orderedColumns.length - visible.length,
      fkColumns,
      fkTargetsByCol,
      uniqueColumns,
      indexedColumns,
    };
  }

  return {
    orderedColumns,
    visibleColumns: orderedColumns,
    hiddenCount: 0,
    fkColumns,
    fkTargetsByCol,
    uniqueColumns,
    indexedColumns,
  };
}

/**
 * Estimates the exact rendered width and height of a TableNode on the ReactFlow canvas.
 */
export function estimateNodeDimensions(
  table: TableSchema,
  options?: { viewMode?: ErViewMode; isExpanded?: boolean }
): { width: number; height: number } {
  const viewMode = options?.viewMode ?? "all";
  const isExpanded = options?.isExpanded ?? false;

  const analysis = analyzeTableColumns(table, viewMode, isExpanded);

  // Estimate width from table name and visible columns
  let maxChars = table.name.length + 10;
  for (const col of analysis.visibleColumns) {
    const typeStr = formatColumnType(col.data_type);
    const rowChars = col.name.length + typeStr.length + (col.is_pk ? 5 : 0) + (analysis.fkColumns.has(col.name) ? 5 : 0);
    if (rowChars > maxChars) maxChars = rowChars;
  }

  const width = Math.min(
    NODE_MAX_WIDTH,
    Math.max(NODE_MIN_WIDTH, Math.round(maxChars * 7.5 + 48))
  );

  if (viewMode === "compact") {
    return { width, height: COMPACT_HEIGHT };
  }

  const rowsCount = Math.max(1, analysis.visibleColumns.length);
  const hasFooter =
    analysis.hiddenCount > 0 ||
    (viewMode === "all" && (table.columns?.length || 0) > DEFAULT_VISIBLE_COLS);

  const height =
    HEADER_HEIGHT +
    rowsCount * ROW_HEIGHT +
    (hasFooter ? FOOTER_HEIGHT : 14);

  return { width, height };
}

export interface InferredRelation {
  id: string;
  sourceTable: string;
  sourceCol: string;
  targetTable: string;
  targetCol: string;
}

function normalizeTableToken(name: string): string {
  const lower = name.toLowerCase().trim();
  if (lower.endsWith("ies") && lower.length > 4) return `${lower.slice(0, -3)}y`;
  if (lower.endsWith("ses") && lower.length > 4) return lower.slice(0, -2);
  if (lower.endsWith("s") && !lower.endsWith("ss") && lower.length > 3) return lower.slice(0, -1);
  return lower;
}

/**
 * Infers likely foreign-key relationships from naming conventions (e.g. `user_id` -> `users.id` or `users._id`)
 * when a database has no explicit foreign keys (such as MongoDB or un-constrained SQL schemas).
 */
export function inferImplicitRelationsFromSchema(
  tables: TableSchema[],
  existingEdgeKeys?: Set<string>
): InferredRelation[] {
  const byToken = new Map<string, TableSchema>();
  for (const t of tables) {
    byToken.set(t.name.toLowerCase(), t);
    byToken.set(normalizeTableToken(t.name), t);
  }

  const inferred: InferredRelation[] = [];
  const seen = new Set<string>(existingEdgeKeys);

  for (const t of tables) {
    for (const col of t.columns || []) {
      const colLower = col.name.toLowerCase();
      if (colLower === "id" || colLower === "_id") continue;

      let candidatePrefix: string | null = null;
      if (colLower.endsWith("_id") && colLower.length > 3) {
        candidatePrefix = colLower.slice(0, -3);
      } else if (col.name.endsWith("Id") && col.name.length > 2) {
        candidatePrefix = col.name.slice(0, -2).toLowerCase();
      }

      if (!candidatePrefix) continue;

      const target =
        byToken.get(candidatePrefix) ||
        byToken.get(normalizeTableToken(candidatePrefix));

      if (!target || target.name === t.name) continue;

      const targetPk =
        target.columns.find((c) => c.is_pk) ||
        target.columns.find((c) => c.name === "id" || c.name === "_id");

      if (!targetPk) continue;

      const key = `${t.name}:${col.name}->${target.name}:${targetPk.name}`;
      if (seen.has(key)) continue;
      seen.add(key);

      inferred.push({
        id: `inferred-${t.name}-${col.name}-${target.name}-${targetPk.name}`,
        sourceTable: t.name,
        sourceCol: col.name,
        targetTable: target.name,
        targetCol: targetPk.name,
      });
    }
  }

  return inferred;
}

interface DirectedLink {
  parent: string; // referenced table (PK)
  child: string;  // referencing table (FK)
}

function collectLinks(
  tables: TableSchema[],
  virtualEdges: VirtualEdgeSpec[] = [],
  inferImplicit = true
): DirectedLink[] {
  const tableSet = new Set(tables.map((t) => t.name));
  const links: DirectedLink[] = [];
  const seenPairs = new Set<string>();

  const addLink = (child: string, parent: string) => {
    if (!tableSet.has(child) || !tableSet.has(parent) || child === parent) return;
    const key = `${parent}->${child}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);
    links.push({ parent, child });
  };

  for (const t of tables) {
    for (const fk of t.foreignKeys || []) {
      addLink(t.name, fk.referenced_table);
    }
  }

  for (const ve of virtualEdges) {
    addLink(ve.source, ve.target);
  }

  if (links.length === 0 && inferImplicit) {
    const inferred = inferImplicitRelationsFromSchema(tables);
    for (const inf of inferred) {
      addLink(inf.sourceTable, inf.targetTable);
    }
  }

  return links;
}

/**
 * Resolves any remaining bounding-box overlaps in-place so no two tables ever collide.
 */
function resolveBoundingBoxCollisions(
  positions: Record<string, { x: number; y: number }>,
  dims: Map<string, { width: number; height: number }>
): void {
  const names = Object.keys(positions);
  if (names.length <= 1) return;

  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    names.sort((a, b) => positions[a].x - positions[b].x || positions[a].y - positions[b].y);

    for (let i = 0; i < names.length; i++) {
      const a = names[i];
      const posA = positions[a];
      const dimA = dims.get(a) || { width: 300, height: 220 };

      for (let j = i + 1; j < names.length; j++) {
        const b = names[j];
        const posB = positions[b];
        const dimB = dims.get(b) || { width: 300, height: 220 };

        const overlapX =
          posA.x < posB.x + dimB.width + 24 && posB.x < posA.x + dimA.width + 24;
        const overlapY =
          posA.y < posB.y + dimB.height + 20 && posB.y < posA.y + dimA.height + 20;

        if (overlapX && overlapY) {
          posB.y = posA.y + dimA.height + ROW_GAP;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
}

/**
 * Packs a list of tables into a multi-column masonry grid starting at `(originX, originY)`
 * using shortest-column-first placement.
 */
function layoutMasonryGrid(
  tableNames: string[],
  dims: Map<string, { width: number; height: number }>,
  degreeMap: Map<string, number>,
  originX: number,
  originY: number,
  forcedCols?: number
): { positions: Record<string, { x: number; y: number }>; width: number; height: number } {
  const positions: Record<string, { x: number; y: number }> = {};
  if (tableNames.length === 0) {
    return { positions, width: 0, height: 0 };
  }

  // Group by naming prefix (e.g. `auth_users`, `auth_roles`) then degree then name
  const sorted = [...tableNames].sort((a, b) => {
    const prefixA = a.includes("_") ? a.split("_")[0].toLowerCase() : "";
    const prefixB = b.includes("_") ? b.split("_")[0].toLowerCase() : "";
    if (prefixA && prefixB && prefixA !== prefixB) {
      return prefixA.localeCompare(prefixB);
    }
    const degDiff = (degreeMap.get(b) || 0) - (degreeMap.get(a) || 0);
    if (degDiff !== 0) return degDiff;
    return a.localeCompare(b);
  });

  const colCount =
    forcedCols ??
    Math.max(2, Math.min(5, Math.ceil(Math.sqrt(sorted.length * 1.25))));

  const colHeights = new Array<number>(colCount).fill(0);
  const colMaxWidths = new Array<number>(colCount).fill(NODE_MIN_WIDTH);
  const colAssignments: { name: string; yOffset: number }[][] = Array.from(
    { length: colCount },
    () => []
  );

  for (const name of sorted) {
    const d = dims.get(name) || { width: 300, height: 220 };
    // Pick column with minimum current height
    let bestCol = 0;
    for (let c = 1; c < colCount; c++) {
      if (colHeights[c] < colHeights[bestCol]) {
        bestCol = c;
      }
    }

    const yOffset = colHeights[bestCol];
    colAssignments[bestCol].push({ name, yOffset });
    colHeights[bestCol] += d.height + ROW_GAP;
    if (d.width > colMaxWidths[bestCol]) {
      colMaxWidths[bestCol] = d.width;
    }
  }

  let runningX = originX;
  let maxTotalHeight = 0;

  for (let c = 0; c < colCount; c++) {
    if (colAssignments[c].length === 0) continue;
    for (const item of colAssignments[c]) {
      positions[item.name] = {
        x: runningX,
        y: originY + item.yOffset,
      };
    }
    const colH = colHeights[c] - ROW_GAP;
    if (colH > maxTotalHeight) maxTotalHeight = colH;
    runningX += colMaxWidths[c] + COL_GAP * 0.75;
  }

  return {
    positions,
    width: Math.max(0, runningX - originX - COL_GAP * 0.75),
    height: maxTotalHeight,
  };
}

/**
 * Layouts a single connected component using cycle-safe longest-path layering (Sugiyama DAG),
 * barycenter edge-crossing minimization, and vertical column centering.
 */
function layoutConnectedComponentHierarchical(
  compTables: string[],
  compLinks: DirectedLink[],
  dims: Map<string, { width: number; height: number }>,
  originX: number,
  originY: number
): { positions: Record<string, { x: number; y: number }>; width: number; height: number } {
  const childrenOf = new Map<string, string[]>();
  const parentsOf = new Map<string, string[]>();
  for (const name of compTables) {
    childrenOf.set(name, []);
    parentsOf.set(name, []);
  }
  for (const link of compLinks) {
    childrenOf.get(link.parent)?.push(link.child);
    parentsOf.get(link.parent);
    parentsOf.get(link.child)?.push(link.parent);
  }

  // 1. Break cycles using DFS ordered by (childrenCount - parentsCount) descending
  const orderedForDfs = [...compTables].sort((a, b) => {
    const scoreA = (childrenOf.get(a)?.length || 0) - (parentsOf.get(a)?.length || 0);
    const scoreB = (childrenOf.get(b)?.length || 0) - (parentsOf.get(b)?.length || 0);
    return scoreB - scoreA || a.localeCompare(b);
  });

  const state = new Map<string, "visiting" | "visited">();
  const backEdges = new Set<string>();

  const dfs = (u: string) => {
    state.set(u, "visiting");
    for (const v of childrenOf.get(u) || []) {
      const st = state.get(v);
      if (st === "visiting") {
        backEdges.add(`${u}->${v}`);
      } else if (!st) {
        dfs(v);
      }
    }
    state.set(u, "visited");
  };

  for (const name of orderedForDfs) {
    if (!state.has(name)) dfs(name);
  }

  const dagLinks = compLinks.filter((l) => !backEdges.has(`${l.parent}->${l.child}`));

  // 2. Assign layers (Parent = Layer 0 on Left, Child = Layer 1+ on Right)
  const layer = new Map<string, number>();
  for (const name of compTables) layer.set(name, 0);

  const maxIter = compTables.length + 2;
  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false;
    for (const l of dagLinks) {
      const pLayer = layer.get(l.parent) || 0;
      const cLayer = layer.get(l.child) || 0;
      if (cLayer <= pLayer) {
        layer.set(l.child, pLayer + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Pull root nodes closer to their children so edges don't span unnecessary empty layers
  for (const name of compTables) {
    const incoming = dagLinks.filter((l) => l.child === name);
    const outgoing = dagLinks.filter((l) => l.parent === name);
    if (incoming.length === 0 && outgoing.length > 0) {
      const minChildLayer = Math.min(...outgoing.map((l) => layer.get(l.child) || 1));
      if (minChildLayer > 1) {
        layer.set(name, minChildLayer - 1);
      }
    }
  }

  // Group into raw layers
  const rawLayers = new Map<number, string[]>();
  for (const name of compTables) {
    const l = layer.get(name) || 0;
    const list = rawLayers.get(l) || [];
    list.push(name);
    rawLayers.set(l, list);
  }

  const sortedLayerIndices = [...rawLayers.keys()].sort((a, b) => a - b);

  // Split overly tall layers (> 5 tables) into adjacent sub-columns
  const MAX_TABLES_PER_COLUMN = 5;
  const columns: string[][] = [];
  for (const lIdx of sortedLayerIndices) {
    const list = rawLayers.get(lIdx) || [];
    list.sort((a, b) => {
      const degA = (childrenOf.get(a)?.length || 0) + (parentsOf.get(a)?.length || 0);
      const degB = (childrenOf.get(b)?.length || 0) + (parentsOf.get(b)?.length || 0);
      return degB - degA || a.localeCompare(b);
    });
    for (let i = 0; i < list.length; i += MAX_TABLES_PER_COLUMN) {
      columns.push(list.slice(i, i + MAX_TABLES_PER_COLUMN));
    }
  }

  // 3. Barycenter Crossing Minimization (4 forward/backward sweeps)
  const neighborsOf = new Map<string, string[]>();
  for (const name of compTables) {
    const set = new Set<string>([
      ...(childrenOf.get(name) || []),
      ...(parentsOf.get(name) || []),
    ]);
    neighborsOf.set(name, [...set]);
  }

  const computeTempCenters = (): Map<string, number> => {
    const centers = new Map<string, number>();
    for (const col of columns) {
      let y = 0;
      for (const name of col) {
        const h = dims.get(name)?.height || 220;
        centers.set(name, y + h / 2);
        y += h + ROW_GAP;
      }
    }
    return centers;
  };

  for (let sweep = 0; sweep < 4; sweep++) {
    const centers = computeTempCenters();
    const indices =
      sweep % 2 === 0
        ? columns.map((_, i) => i)
        : columns.map((_, i) => columns.length - 1 - i);

    for (const cIdx of indices) {
      const col = columns[cIdx];
      if (col.length <= 1) continue;

      const barycenters = new Map<string, number>();
      col.forEach((name, idx) => {
        const nbrs = (neighborsOf.get(name) || []).filter((n) => !col.includes(n));
        if (nbrs.length === 0) {
          barycenters.set(name, idx * 250);
        } else {
          const avg =
            nbrs.reduce((sum, n) => sum + (centers.get(n) ?? idx * 250), 0) /
            nbrs.length;
          barycenters.set(name, avg);
        }
      });

      col.sort((a, b) => {
        const diff = (barycenters.get(a) || 0) - (barycenters.get(b) || 0);
        if (Math.abs(diff) > 5) return diff;
        return a.localeCompare(b);
      });
    }
  }

  // 4. Compute exact column heights and vertically center columns relative to the tallest column
  const colStats = columns.map((col) => {
    let totalHeight = 0;
    let maxWidth = NODE_MIN_WIDTH;
    col.forEach((name, idx) => {
      const d = dims.get(name) || { width: 300, height: 220 };
      totalHeight += d.height + (idx < col.length - 1 ? ROW_GAP : 0);
      if (d.width > maxWidth) maxWidth = d.width;
    });
    return { totalHeight, maxWidth };
  });

  const maxColHeight = Math.max(0, ...colStats.map((s) => s.totalHeight));
  const positions: Record<string, { x: number; y: number }> = {};

  let currentX = originX;
  for (let cIdx = 0; cIdx < columns.length; cIdx++) {
    const col = columns[cIdx];
    const { totalHeight, maxWidth } = colStats[cIdx];
    let currentY = originY + Math.max(0, Math.round((maxColHeight - totalHeight) / 2));

    for (const name of col) {
      const d = dims.get(name) || { width: 300, height: 220 };
      positions[name] = { x: currentX, y: currentY };
      currentY += d.height + ROW_GAP;
    }

    currentX += maxWidth + COL_GAP;
  }

  return {
    positions,
    width: Math.max(0, currentX - originX - COL_GAP),
    height: maxColHeight,
  };
}

/**
 * Layouts tables in a radial hub-and-spoke pattern around high-degree tables.
 */
function layoutRadialMode(
  tables: TableSchema[],
  links: DirectedLink[],
  dims: Map<string, { width: number; height: number }>,
  degreeMap: Map<string, number>,
  focusTableId?: string | null
): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {};
  const connected = tables.filter(
    (t) => (degreeMap.get(t.name) || 0) > 0 || t.name === focusTableId
  );
  const isolated = tables.filter(
    (t) => (degreeMap.get(t.name) || 0) === 0 && t.name !== focusTableId
  );

  if (connected.length === 0) {
    return layoutMasonryGrid(
      tables.map((t) => t.name),
      dims,
      degreeMap,
      CANVAS_ORIGIN_X,
      CANVAS_ORIGIN_Y
    ).positions;
  }

  // Sort connected tables by degree descending; place top hubs in center and satellites in rings
  const sorted = [...connected].sort((a, b) => {
    if (focusTableId) {
      if (a.name === focusTableId) return -1;
      if (b.name === focusTableId) return 1;
    }
    return (
      (degreeMap.get(b.name) || 0) - (degreeMap.get(a.name) || 0) ||
      a.name.localeCompare(b.name)
    );
  });

  const hub = sorted[0];
  const satellites = sorted.slice(1);
  const innerCount = Math.min(8, satellites.length);
  const innerRing = satellites.slice(0, innerCount);
  const outerRing = satellites.slice(innerCount);

  const centerX = outerRing.length > 0 ? 980 : 620;
  const centerY = outerRing.length > 0 ? 740 : 480;

  const hubDim = dims.get(hub.name) || { width: 300, height: 220 };
  positions[hub.name] = {
    x: Math.round(centerX - hubDim.width / 2),
    y: Math.round(centerY - hubDim.height / 2),
  };

  innerRing.forEach((t, idx) => {
    const angle = (2 * Math.PI * idx) / innerRing.length - Math.PI / 2;
    const d = dims.get(t.name) || { width: 300, height: 220 };
    positions[t.name] = {
      x: Math.round(centerX + Math.cos(angle) * 480 - d.width / 2),
      y: Math.round(centerY + Math.sin(angle) * 380 - d.height / 2),
    };
  });

  outerRing.forEach((t, idx) => {
    const angle = (2 * Math.PI * idx) / outerRing.length - Math.PI / 2;
    const d = dims.get(t.name) || { width: 300, height: 220 };
    positions[t.name] = {
      x: Math.round(centerX + Math.cos(angle) * 900 - d.width / 2),
      y: Math.round(centerY + Math.sin(angle) * 700 - d.height / 2),
    };
  });

  resolveBoundingBoxCollisions(positions, dims);

  if (isolated.length > 0) {
    const maxY = Math.max(
      CANVAS_ORIGIN_Y,
      ...Object.entries(positions).map(
        ([name, pos]) => pos.y + (dims.get(name)?.height || 220)
      )
    );
    const grid = layoutMasonryGrid(
      isolated.map((t) => t.name),
      dims,
      degreeMap,
      CANVAS_ORIGIN_X,
      maxY + COMPONENT_GAP
    );
    Object.assign(positions, grid.positions);
  }

  // Normalize so minX / minY is at least CANVAS_ORIGIN
  const minX = Math.min(...Object.values(positions).map((p) => p.x));
  const minY = Math.min(...Object.values(positions).map((p) => p.y));
  const shiftX = minX < CANVAS_ORIGIN_X ? CANVAS_ORIGIN_X - minX : 0;
  const shiftY = minY < CANVAS_ORIGIN_Y ? CANVAS_ORIGIN_Y - minY : 0;
  if (shiftX !== 0 || shiftY !== 0) {
    for (const key of Object.keys(positions)) {
      positions[key] = {
        x: positions[key].x + shiftX,
        y: positions[key].y + shiftY,
      };
    }
  }

  void links;
  return positions;
}

/**
 * Primary entry point for ER Diagram Clean Layout.
 * Produces a zero-overlap, balanced layout across relational and document schemas.
 */
export function computeCleanLayout(
  tables: TableSchema[],
  options?: LayoutOptions
): Record<string, { x: number; y: number }> {
  if (tables.length === 0) return {};

  const mode = normalizeErLayoutMode(options?.mode, "hierarchical");
  const viewMode = normalizeErViewMode(options?.viewMode, "all");
  const expandedTables = options?.expandedTables ?? new Set<string>();
  const virtualEdges = options?.virtualEdges ?? [];
  const inferImplicit = options?.inferImplicitRelations ?? true;

  const dims = new Map<string, { width: number; height: number }>();
  for (const t of tables) {
    dims.set(
      t.name,
      estimateNodeDimensions(t, {
        viewMode,
        isExpanded: expandedTables.has(t.name),
      })
    );
  }

  const links = collectLinks(tables, virtualEdges, inferImplicit);
  const degreeMap = new Map<string, number>();
  for (const t of tables) degreeMap.set(t.name, 0);
  for (const l of links) {
    degreeMap.set(l.parent, (degreeMap.get(l.parent) || 0) + 1);
    degreeMap.set(l.child, (degreeMap.get(l.child) || 0) + 1);
  }

  if (mode === "grid") {
    const res = layoutMasonryGrid(
      tables.map((t) => t.name),
      dims,
      degreeMap,
      CANVAS_ORIGIN_X,
      CANVAS_ORIGIN_Y
    );
    resolveBoundingBoxCollisions(res.positions, dims);
    return res.positions;
  }

  if (mode === "radial") {
    return layoutRadialMode(
      tables,
      links,
      dims,
      degreeMap,
      options?.focusTableId
    );
  }

  // Mode: "hierarchical" (Connected Components DAG + Masonry Standalone Grid)
  const adj = new Map<string, Set<string>>();
  for (const t of tables) adj.set(t.name, new Set());
  for (const l of links) {
    adj.get(l.parent)?.add(l.child);
    adj.get(l.child)?.add(l.parent);
  }

  const visited = new Set<string>();
  const connectedComponents: string[][] = [];
  const isolatedTables: string[] = [];

  for (const t of tables) {
    if (visited.has(t.name)) continue;
    const neighbors = adj.get(t.name);
    if (!neighbors || neighbors.size === 0) {
      visited.add(t.name);
      isolatedTables.push(t.name);
      continue;
    }

    const comp: string[] = [];
    const queue = [t.name];
    visited.add(t.name);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      for (const nxt of adj.get(curr) || []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    connectedComponents.push(comp);
  }

  // Sort components largest first and pack in a balanced 2D shelf so multiple components
  // don't form an ultra-tall vertical tower or ultra-wide single strip.
  connectedComponents.sort((a, b) => b.length - a.length);

  const componentProbes = connectedComponents.map((comp) => {
    const compSet = new Set(comp);
    const compLinks = links.filter(
      (l) => compSet.has(l.parent) && compSet.has(l.child)
    );
    return layoutConnectedComponentHierarchical(comp, compLinks, dims, 0, 0);
  });

  const totalCompArea = componentProbes.reduce(
    (sum, probe) =>
      sum + (probe.width + COMPONENT_GAP) * (probe.height + COMPONENT_GAP),
    0
  );
  const dynamicShelfWidth = Math.max(
    900,
    Math.min(2200, Math.round(Math.sqrt(totalCompArea * 1.45)))
  );

  const positions: Record<string, { x: number; y: number }> = {};
  let shelfX = CANVAS_ORIGIN_X;
  let shelfY = CANVAS_ORIGIN_Y;
  let shelfRowHeight = 0;
  let maxConnectedWidth = 0;

  for (const probe of componentProbes) {
    if (
      shelfX > CANVAS_ORIGIN_X &&
      shelfX + probe.width > CANVAS_ORIGIN_X + dynamicShelfWidth
    ) {
      shelfX = CANVAS_ORIGIN_X;
      shelfY += shelfRowHeight + COMPONENT_GAP;
      shelfRowHeight = 0;
    }

    for (const [tName, relPos] of Object.entries(probe.positions)) {
      positions[tName] = {
        x: shelfX + relPos.x,
        y: shelfY + relPos.y,
      };
    }

    const rightEdge = shelfX + probe.width - CANVAS_ORIGIN_X;
    if (rightEdge > maxConnectedWidth) {
      maxConnectedWidth = rightEdge;
    }
    shelfX += probe.width + COMPONENT_GAP;
    if (probe.height > shelfRowHeight) {
      shelfRowHeight = probe.height;
    }
  }

  const cursorY =
    connectedComponents.length > 0
      ? shelfY + shelfRowHeight + COMPONENT_GAP
      : CANVAS_ORIGIN_Y;

  if (isolatedTables.length > 0) {
    const preferredCols =
      connectedComponents.length > 0
        ? Math.max(
            3,
            Math.min(5, Math.round((maxConnectedWidth + COL_GAP) / (300 + COL_GAP)))
          )
        : Math.max(
            2,
            Math.min(6, Math.ceil(Math.sqrt(isolatedTables.length * 1.35)))
          );

    const grid = layoutMasonryGrid(
      isolatedTables,
      dims,
      degreeMap,
      CANVAS_ORIGIN_X,
      cursorY,
      preferredCols
    );
    Object.assign(positions, grid.positions);
  }

  resolveBoundingBoxCollisions(positions, dims);
  return positions;
}

/**
 * Detects whether a saved layout loaded from disk has overlapping table cards
 * or is a degenerate single-column stack from the legacy layout algorithm.
 */
export function hasLayoutCollisions(
  savedNodes: { id: string; position: { x: number; y: number } }[],
  tables: Record<string, TableSchema>,
  viewMode: ErViewMode = "all"
): boolean {
  const validNodes = savedNodes.filter((n) => Boolean(tables[n.id]));
  if (validNodes.length <= 1) return false;

  // Detect legacy single-column stack: >= 4 tables all at the exact same X (e.g. x === 50)
  const xCounts = new Map<number, number>();
  for (const n of validNodes) {
    const rx = Math.round(n.position.x);
    xCounts.set(rx, (xCounts.get(rx) || 0) + 1);
  }
  const maxSameX = Math.max(...xCounts.values());
  if (validNodes.length >= 4 && maxSameX === validNodes.length) {
    return true;
  }

  // Detect bounding-box overlap (> 16px intersection)
  const dimsById = new Map<string, { width: number; height: number }>();
  for (const n of validNodes) {
    dimsById.set(n.id, estimateNodeDimensions(tables[n.id], { viewMode }));
  }

  for (let i = 0; i < validNodes.length; i++) {
    const a = validNodes[i];
    const dimA = dimsById.get(a.id)!;
    for (let j = i + 1; j < validNodes.length; j++) {
      const b = validNodes[j];
      const dimB = dimsById.get(b.id)!;

      const overlapX =
        Math.min(a.position.x + dimA.width, b.position.x + dimB.width) -
        Math.max(a.position.x, b.position.x);
      const overlapY =
        Math.min(a.position.y + dimA.height, b.position.y + dimB.height) -
        Math.max(a.position.y, b.position.y);

      if (overlapX > 16 && overlapY > 16) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Strips handle suffixes (`-left`, `-left-src`, `-right`, `-right-tgt`) to recover the raw column name.
 */
export function extractColumnFromHandle(handleId?: string | null): string {
  if (!handleId) return "";
  return handleId
    .replace(/-(left-src|right-tgt|left|right)$/, "");
}

/**
 * Dynamically selects the optimal left/right handles for each edge based on the relative
 * X coordinates of its source and target nodes, and falls back to header handles when
 * a column is hidden (e.g. in compact mode or collapsed table).
 */
export function resolveOptimalEdgeHandles(
  nodes: Node[],
  edges: Edge[],
  viewMode: ErViewMode = "all",
  expandedTables: Set<string> = new Set(),
  edgeStyle: ErEdgeStyle = "smoothstep",
  onlyForNodeId?: string
): Edge[] {
  if (edges.length === 0) return edges;

  const nodeMap = new Map<string, Node>(nodes.map((n) => [n.id, n]));
  const visibleColsCache = new Map<string, Set<string>>();

  const isColVisible = (node: Node, colName: string): boolean => {
    if (!colName || colName === "__header") return false;
    if (viewMode === "compact") return false;
    let visibleSet = visibleColsCache.get(node.id);
    if (!visibleSet) {
      const schema = node.data?.tableSchema as TableSchema | undefined;
      if (!schema) return true;
      const analysis = analyzeTableColumns(
        schema,
        viewMode,
        expandedTables.has(node.id)
      );
      visibleSet = new Set(analysis.visibleColumns.map((c) => c.name));
      visibleColsCache.set(node.id, visibleSet);
    }
    return visibleSet.has(colName);
  };

  const edgeType =
    edgeStyle === "bezier"
      ? "default"
      : edgeStyle === "straight"
      ? "straight"
      : "smoothstep";

  let anyChanged = false;
  const nextEdges = edges.map((edge) => {
    if (
      onlyForNodeId &&
      edge.source !== onlyForNodeId &&
      edge.target !== onlyForNodeId
    ) {
      return edge;
    }

    const srcNode = nodeMap.get(edge.source);
    const tgtNode = nodeMap.get(edge.target);
    if (!srcNode || !tgtNode) return edge;

    const rawSrcCol =
      (edge.data?.sourceCol as string | undefined) ||
      extractColumnFromHandle(edge.sourceHandle);
    const rawTgtCol =
      (edge.data?.targetCol as string | undefined) ||
      extractColumnFromHandle(edge.targetHandle);

    const srcVisible = isColVisible(srcNode, rawSrcCol);
    const tgtVisible = isColVisible(tgtNode, rawTgtCol);

    const srcColKey = srcVisible ? rawSrcCol : "__header";
    const tgtColKey = tgtVisible ? rawTgtCol : "__header";

    const srcX = srcNode.position.x;
    const tgtX = tgtNode.position.x;
    const deltaX = tgtX - srcX;

    let sourceHandle: string;
    let targetHandle: string;

    if (edge.source === edge.target) {
      sourceHandle = `${srcColKey}-right`;
      targetHandle = `${tgtColKey}-right-tgt`;
    } else if (deltaX > 140) {
      sourceHandle = `${srcColKey}-right`;
      targetHandle = `${tgtColKey}-left`;
    } else if (deltaX < -140) {
      sourceHandle = `${srcColKey}-left-src`;
      targetHandle = `${tgtColKey}-right-tgt`;
    } else {
      sourceHandle = `${srcColKey}-right`;
      targetHandle = `${tgtColKey}-right-tgt`;
    }

    if (
      edge.type === edgeType &&
      edge.sourceHandle === sourceHandle &&
      edge.targetHandle === targetHandle &&
      edge.data?.sourceCol === rawSrcCol &&
      edge.data?.targetCol === rawTgtCol
    ) {
      return edge;
    }

    anyChanged = true;
    return {
      ...edge,
      type: edgeType,
      sourceHandle,
      targetHandle,
      data: {
        ...edge.data,
        sourceCol: rawSrcCol,
        targetCol: rawTgtCol,
      },
    };
  });

  return anyChanged ? nextEdges : edges;
}

const DOMAIN_CLUSTER_PALETTE = [
  "#3b82f6", // Blue
  "#8b5cf6", // Violet
  "#10b981", // Emerald
  "#f59e0b", // Amber
  "#06b6d4", // Cyan
  "#ec4899", // Pink
  "#f97316", // Orange
  "#6366f1", // Indigo
];

const SEMANTIC_DOMAIN_RULES: { label: string; color: string; reason: string; keywords: RegExp }[] = [
  {
    label: "Users & Identity",
    color: "#3b82f6",
    reason: "Identity, authentication, and access control entities",
    keywords: /(^|_)(user|users|account|accounts|profile|profiles|auth|role|roles|permission|permissions|session|sessions|token|tokens|member|members|tenant|tenants|org|organizations)($|_)/i,
  },
  {
    label: "Orders & Billing",
    color: "#10b981",
    reason: "Order fulfillment, payment transactions, and billing flow",
    keywords: /(^|_)(order|orders|payment|payments|invoice|invoices|billing|transaction|transactions|subscription|subscriptions|cart|carts|checkout|refund|refunds|ledger|wallet)($|_)/i,
  },
  {
    label: "Catalog & Inventory",
    color: "#f59e0b",
    reason: "Product catalog, categories, pricing, and stock management",
    keywords: /(^|_)(product|products|catalog|category|categories|brand|brands|item|items|sku|inventory|stock|warehouse|supplier|suppliers|variant|variants|price|pricing)($|_)/i,
  },
  {
    label: "Content & Media",
    color: "#8b5cf6",
    reason: "Editorial content, user interactions, media, and notifications",
    keywords: /(^|_)(post|posts|article|articles|comment|comments|page|pages|media|file|files|asset|assets|attachment|attachments|tag|tags|message|messages|notification|notifications)($|_)/i,
  },
  {
    label: "Operations & CRM",
    color: "#06b6d4",
    reason: "Customer relationship management, projects, and logistics",
    keywords: /(^|_)(customer|customers|client|clients|lead|leads|contact|contacts|ticket|tickets|project|projects|task|tasks|shipment|shipments|delivery|address|addresses)($|_)/i,
  },
  {
    label: "System & Analytics",
    color: "#ec4899",
    reason: "Platform configuration, audit trails, background jobs, and telemetry",
    keywords: /(^|_)(log|logs|audit|event|events|metric|metrics|setting|settings|config|configs|job|jobs|queue|webhook|webhooks|migration|migrations|flag|flags|history)($|_)/i,
  },
];

export interface ParsedPromptHints {
  layoutMode?: ErLayoutMode;
  viewMode?: ErViewMode;
  edgeStyle?: ErEdgeStyle;
  focusTables: string[];
  targetDomainCount?: number;
  isolateSystemTables?: boolean;
}

/**
 * Parses English and Vietnamese natural-language layout instructions into structured
 * ER diagram hints so both AI-assisted and offline heuristic layouts honor user intent.
 */
export function parseErLayoutPromptHints(
  prompt: string,
  tableNames: string[] = []
): ParsedPromptHints {
  const raw = (prompt || "").trim();
  if (!raw) {
    return { focusTables: [] };
  }

  const hints: ParsedPromptHints = {
    focusTables: [],
  };

  // 1. Layout mode hints (English + Vietnamese)
  if (
    /\b(radial|hub|spoke|center|central)\b|(trung tâm|tâm vệ tinh|xung quanh|quanh bảng)/i.test(
      raw
    )
  ) {
    hints.layoutMode = "radial";
  } else if (
    /\b(grid|masonry|compact grid)\b|(dạng lưới|lưới gọn|ô lưới)/i.test(raw)
  ) {
    hints.layoutMode = "grid";
  } else if (
    /\b(hierarchical|dag|hierarchy|left-to-right|left to right|top-down)\b|(phân cấp|phân tầng|trái sang phải)/i.test(
      raw
    )
  ) {
    hints.layoutMode = "hierarchical";
  }

  // 2. View mode hints (English + Vietnamese)
  if (
    /\b(compact|minimal|collapse all)\b|(thu gọn|tối giản|chỉ hiện tên)/i.test(
      raw
    )
  ) {
    hints.viewMode = "compact";
  } else if (
    /\b(keys only|only keys|primary keys|foreign keys only)\b|(chỉ hiện khóa|chỉ khóa)/i.test(
      raw
    )
  ) {
    hints.viewMode = "keys";
  } else if (
    /\b(all columns|full columns|show all)\b|(tất cả cột|đầy đủ cột)/i.test(raw)
  ) {
    hints.viewMode = "all";
  }

  // 3. Edge style hints (English + Vietnamese)
  if (/\b(bezier|curved|curve)\b|(đường cong|uốn cong)/i.test(raw)) {
    hints.edgeStyle = "bezier";
  } else if (/\b(straight|direct line)\b|(đường thẳng)/i.test(raw)) {
    hints.edgeStyle = "straight";
  } else if (
    /\b(orthogonal|smoothstep|right angle)\b|(vuông góc)/i.test(raw)
  ) {
    hints.edgeStyle = "smoothstep";
  }

  // 4. Target domain/group count (e.g. "3 domains", "2 nhóm", "4 phân hệ")
  const countMatch = raw.match(
    /(\d+)\s*(?:domains?|groups?|modules?|clusters?|nhóm|phân hệ|cụm|phân khu)/i
  );
  if (countMatch) {
    const parsedCount = parseInt(countMatch[1], 10);
    if (Number.isFinite(parsedCount) && parsedCount >= 1 && parsedCount <= 12) {
      hints.targetDomainCount = parsedCount;
    }
  }

  // 5. Isolate system/audit/log tables
  if (
    /\b(log|logs|audit|system|config|history)\b|(tách riêng|bảng phụ|hệ thống)/i.test(
      raw
    )
  ) {
    hints.isolateSystemTables = true;
  }

  // 6. Focus table names mentioned in prompt (ordered by appearance in prompt)
  const matchedTables: { name: string; index: number }[] = [];
  for (const tName of tableNames) {
    if (!tName) continue;
    const escaped = tName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|[^a-zA-Z0-9_])${escaped}(?=$|[^a-zA-Z0-9_])`, "i");
    const m = regex.exec(raw);
    if (m) {
      matchedTables.push({ name: tName, index: m.index });
    }
  }
  matchedTables.sort((a, b) => a.index - b.index);
  hints.focusTables = matchedTables.map((m) => m.name);

  return hints;
}

/**
 * Deterministic smart domain clustering based on semantic table naming + FK graph affinity.
 * Used both as an instant fallback if AI is not configured and to categorize any tables
 * omitted from an AI response.
 */
export function buildHeuristicDomains(
  tables: TableSchema[],
  virtualEdges: VirtualEdgeSpec[] = [],
  customPrompt?: string
): ErDomainGroup[] {
  if (tables.length === 0) return [];

  const hints = customPrompt
    ? parseErLayoutPromptHints(
        customPrompt,
        tables.map((t) => t.name)
      )
    : { focusTables: [] };

  const links = collectLinks(tables, virtualEdges, true);
  const assignedDomain = new Map<string, string>();
  const domainColorMap = new Map<string, string>();
  const domainReasonMap = new Map<string, string>();

  // Step 1: Match semantic domain rules
  for (const t of tables) {
    for (const rule of SEMANTIC_DOMAIN_RULES) {
      if (rule.keywords.test(t.name)) {
        assignedDomain.set(t.name, rule.label);
        domainColorMap.set(rule.label, rule.color);
        domainReasonMap.set(rule.label, rule.reason);
        break;
      }
    }
  }

  // Step 2: Prefix-based grouping for unmatched tables that share a prefix (e.g. `hr_employees`, `hr_payroll`)
  const prefixBuckets = new Map<string, string[]>();
  for (const t of tables) {
    if (assignedDomain.has(t.name)) continue;
    if (t.name.includes("_")) {
      const prefix = t.name.split("_")[0].toLowerCase();
      if (prefix.length >= 2 && prefix !== "tbl" && prefix !== "tb") {
        const list = prefixBuckets.get(prefix) || [];
        list.push(t.name);
        prefixBuckets.set(prefix, list);
      }
    }
  }
  for (const [prefix, names] of prefixBuckets.entries()) {
    if (names.length >= 2) {
      const label = `${prefix.charAt(0).toUpperCase()}${prefix.slice(1)} Module`;
      domainReasonMap.set(
        label,
        `Grouped by shared '${prefix}_' table prefix and FK relationships`
      );
      for (const n of names) {
        assignedDomain.set(n, label);
      }
    }
  }

  // Step 3: Propagate domain labels across FK links (2 passes) so child/join tables join their parent's domain
  for (let pass = 0; pass < 2; pass++) {
    for (const l of links) {
      const pDom = assignedDomain.get(l.parent);
      const cDom = assignedDomain.get(l.child);
      if (pDom && !cDom) {
        assignedDomain.set(l.child, pDom);
      } else if (cDom && !pDom) {
        assignedDomain.set(l.parent, cDom);
      }
    }
  }

  // Step 4: Group any remaining connected components into their own domain or "Core Entities"
  const adj = new Map<string, Set<string>>();
  for (const t of tables) adj.set(t.name, new Set());
  for (const l of links) {
    adj.get(l.parent)?.add(l.child);
    adj.get(l.child)?.add(l.parent);
  }

  let customIdx = 1;
  for (const t of tables) {
    if (assignedDomain.has(t.name)) continue;
    const nbrs = adj.get(t.name);
    if (nbrs && nbrs.size > 0) {
      // Check if any neighbor already has a domain
      let foundNbrDomain: string | undefined;
      for (const nb of nbrs) {
        if (assignedDomain.has(nb)) {
          foundNbrDomain = assignedDomain.get(nb);
          break;
        }
      }
      const label =
        foundNbrDomain ||
        (customIdx === 1 ? "Core Domain" : `Domain Group ${customIdx++}`);
      if (!domainReasonMap.has(label)) {
        domainReasonMap.set(
          label,
          "Grouped by foreign-key graph connectivity and entity affinity"
        );
      }
      assignedDomain.set(t.name, label);
      for (const nb of nbrs) {
        if (!assignedDomain.has(nb)) assignedDomain.set(nb, label);
      }
    } else {
      const label = "General & Lookup";
      if (!domainReasonMap.has(label)) {
        domainReasonMap.set(label, "Standalone lookup and utility tables");
      }
      assignedDomain.set(t.name, label);
    }
  }

  if (hints.isolateSystemTables) {
    for (const t of tables) {
      if (
        /(log|logs|audit|system|config|setting|settings|history|metric|metrics)/i.test(
          t.name
        )
      ) {
        assignedDomain.set(t.name, "System & Analytics");
        domainColorMap.set("System & Analytics", "#ec4899");
        domainReasonMap.set(
          "System & Analytics",
          "Isolated system, configuration, and audit tables per prompt"
        );
      }
    }
  }

  const grouped = new Map<string, string[]>();
  for (const t of tables) {
    const dom = assignedDomain.get(t.name) || "Core Domain";
    const list = grouped.get(dom) || [];
    list.push(t.name);
    grouped.set(dom, list);
  }

  let paletteIdx = 0;
  let result: ErDomainGroup[] = [];
  for (const [name, tableList] of grouped.entries()) {
    const color =
      domainColorMap.get(name) ||
      DOMAIN_CLUSTER_PALETTE[paletteIdx++ % DOMAIN_CLUSTER_PALETTE.length];
    result.push({
      name,
      color,
      tables: tableList,
      reason:
        domainReasonMap.get(name) ||
        "Grouped by domain affinity and FK relationships",
    });
  }

  // Apply focusTables hints: prioritize domains containing focusTables and set tier 0 for focusTables
  if (hints.focusTables.length > 0) {
    const focusSet = new Set(hints.focusTables);
    result = result.map((dom) => {
      const domFocus = dom.tables.filter((t) => focusSet.has(t));
      if (domFocus.length === 0) return dom;

      const reorderedTables = [
        ...domFocus,
        ...dom.tables.filter((t) => !focusSet.has(t)),
      ];
      const tiers: Record<string, number> = { ...(dom.table_tiers || {}) };
      for (const tName of reorderedTables) {
        if (focusSet.has(tName)) {
          tiers[tName] = 0;
        } else if (tiers[tName] === undefined) {
          const isDirectNbr = domFocus.some((ft) => adj.get(ft)?.has(tName));
          tiers[tName] = isDirectNbr ? 1 : 2;
        }
      }
      return {
        ...dom,
        tables: reorderedTables,
        table_tiers: tiers,
        reason: `Prioritized focus on ${domFocus.join(", ")} — ${
          dom.reason || "Grouped by domain affinity"
        }`,
      };
    });

    result.sort((a, b) => {
      const aFocusIdx = hints.focusTables.findIndex((ft) =>
        a.tables.includes(ft)
      );
      const bFocusIdx = hints.focusTables.findIndex((ft) =>
        b.tables.includes(ft)
      );
      if (aFocusIdx !== -1 && bFocusIdx !== -1) return aFocusIdx - bFocusIdx;
      if (aFocusIdx !== -1) return -1;
      if (bFocusIdx !== -1) return 1;
      return 0;
    });
  }

  // Apply targetDomainCount constraint if specified in prompt
  if (hints.targetDomainCount && hints.targetDomainCount >= 1) {
    const targetK = Math.min(hints.targetDomainCount, tables.length);

    // Merge smallest domains if we have more than targetK
    while (result.length > targetK && result.length >= 2) {
      let smallestIdx = result.length - 1;
      for (let i = result.length - 1; i >= 1; i--) {
        if (result[i].tables.length < result[smallestIdx].tables.length) {
          smallestIdx = i;
        }
      }
      const [removed] = result.splice(smallestIdx, 1);
      const mergeIntoIdx = Math.max(0, smallestIdx - 1);
      const targetDom = result[mergeIntoIdx];
      targetDom.tables = [...targetDom.tables, ...removed.tables];
      if (removed.table_tiers || targetDom.table_tiers) {
        targetDom.table_tiers = {
          ...(targetDom.table_tiers || {}),
          ...(removed.table_tiers || {}),
        };
      }
    }

    // Split largest domains if we have fewer than targetK and enough tables
    while (result.length < targetK) {
      let largestIdx = -1;
      let maxLen = 1;
      for (let i = 0; i < result.length; i++) {
        if (result[i].tables.length > maxLen) {
          maxLen = result[i].tables.length;
          largestIdx = i;
        }
      }
      if (largestIdx === -1) break;

      const sourceDom = result[largestIdx];
      const splitPoint = Math.ceil(sourceDom.tables.length / 2);
      const firstHalf = sourceDom.tables.slice(0, splitPoint);
      const secondHalf = sourceDom.tables.slice(splitPoint);
      sourceDom.tables = firstHalf;

      result.splice(largestIdx + 1, 0, {
        name: `${sourceDom.name} (${result.length + 1})`,
        color:
          DOMAIN_CLUSTER_PALETTE[
            (result.length + paletteIdx++) % DOMAIN_CLUSTER_PALETTE.length
          ],
        tables: secondHalf,
        reason: sourceDom.reason || "Grouped by domain affinity and FK relationships",
      });
    }
  }

  return result;
}

/**
 * Computes a domain-clustered ER layout where each domain is laid out hierarchically
 * inside its own visual zone (`ErDomainRegion`) and domain zones are packed into a
 * readable 16:10 bento grid with zero overlaps.
 */
export function computeDomainClusterLayout(
  tables: TableSchema[],
  rawDomains: ErDomainGroup[],
  options?: LayoutOptions
): {
  positions: Record<string, { x: number; y: number }>;
  nodeColors: Record<string, string>;
  nodeDomains: Record<string, string>;
  domainRegions: ErDomainRegion[];
  domains: ErDomainGroup[];
} {
  if (tables.length === 0) {
    return {
      positions: {},
      nodeColors: {},
      nodeDomains: {},
      domainRegions: [],
      domains: [],
    };
  }

  const mode = normalizeErLayoutMode(options?.mode, "hierarchical");
  const viewMode = normalizeErViewMode(options?.viewMode, "all");
  const expandedTables = options?.expandedTables ?? new Set<string>();
  const virtualEdges = options?.virtualEdges ?? [];
  const inferImplicit = options?.inferImplicitRelations ?? true;

  const tableMap = new Map<string, TableSchema>(tables.map((t) => [t.name, t]));
  const dims = new Map<string, { width: number; height: number }>();
  for (const t of tables) {
    dims.set(
      t.name,
      estimateNodeDimensions(t, {
        viewMode,
        isExpanded: expandedTables.has(t.name),
      })
    );
  }

  const allLinks = collectLinks(tables, virtualEdges, inferImplicit);
  const degreeMap = new Map<string, number>();
  for (const t of tables) degreeMap.set(t.name, 0);
  for (const l of allLinks) {
    degreeMap.set(l.parent, (degreeMap.get(l.parent) || 0) + 1);
    degreeMap.set(l.child, (degreeMap.get(l.child) || 0) + 1);
  }

  // Normalize domains so every table is assigned to exactly one domain
  const seenTables = new Set<string>();
  const normalizedDomains: ErDomainGroup[] = [];

  rawDomains.forEach((dom, idx) => {
    const validTables = (dom.tables || []).filter(
      (tName) => tableMap.has(tName) && !seenTables.has(tName)
    );
    if (validTables.length === 0) return;
    for (const tName of validTables) seenTables.add(tName);
    normalizedDomains.push({
      name: (dom.name || `Domain ${idx + 1}`).trim(),
      color:
        dom.color && /^#[0-9a-fA-F]{6}$/.test(dom.color)
          ? dom.color
          : DOMAIN_CLUSTER_PALETTE[idx % DOMAIN_CLUSTER_PALETTE.length],
      tables: validTables,
      reason: dom.reason,
      table_tiers: dom.table_tiers,
    });
  });

  // Assign any omitted tables to the domain of their FK neighbor or a fallback domain
  const missingTables = tables
    .map((t) => t.name)
    .filter((name) => !seenTables.has(name));

  if (missingTables.length > 0) {
    if (normalizedDomains.length === 0) {
      normalizedDomains.push(...buildHeuristicDomains(tables, virtualEdges));
    } else {
      const leftover: string[] = [];
      for (const mName of missingTables) {
        const linkedDom = normalizedDomains.find((d) =>
          allLinks.some(
            (l) =>
              (l.parent === mName && d.tables.includes(l.child)) ||
              (l.child === mName && d.tables.includes(l.parent))
          )
        );
        if (linkedDom) {
          linkedDom.tables.push(mName);
        } else {
          leftover.push(mName);
        }
      }
      if (leftover.length > 0) {
        normalizedDomains.push({
          name: "Other Tables",
          color:
            DOMAIN_CLUSTER_PALETTE[
              normalizedDomains.length % DOMAIN_CLUSTER_PALETTE.length
            ],
          tables: leftover,
        });
      }
    }
  }

  const DOMAIN_PAD_X = 36;
  const DOMAIN_PAD_TOP = 58;
  const DOMAIN_PAD_BOTTOM = 36;
  const DOMAIN_GAP_X = 110;
  const DOMAIN_GAP_Y = 110;

  // Layout each domain internally in local coordinates (0, 0)
  const localClusters = normalizedDomains.map((dom, idx) => {
    const domSet = new Set(dom.tables);
    const domLinks = allLinks.filter(
      (l) => domSet.has(l.parent) && domSet.has(l.child)
    );

    const hasAiTiers =
      dom.table_tiers &&
      Object.keys(dom.table_tiers).some((k) => domSet.has(k));

    let internalLayout: { positions: Record<string, { x: number; y: number }> };

    if (mode === "grid") {
      internalLayout = layoutMasonryGrid(
        dom.tables,
        dims,
        degreeMap,
        0,
        0,
        Math.max(1, Math.min(3, Math.ceil(Math.sqrt(dom.tables.length))))
      );
    } else if (mode === "radial" && dom.tables.length >= 3 && domLinks.length > 0) {
      const domTableSchemas = dom.tables
        .map((tName) => tableMap.get(tName))
        .filter((t): t is TableSchema => Boolean(t));
      const rawRadial = layoutRadialMode(
        domTableSchemas,
        domLinks,
        dims,
        degreeMap
      );
      const vals = Object.values(rawRadial);
      const minX = vals.length > 0 ? Math.min(...vals.map((p) => p.x)) : 0;
      const minY = vals.length > 0 ? Math.min(...vals.map((p) => p.y)) : 0;
      const shifted: Record<string, { x: number; y: number }> = {};
      for (const [k, p] of Object.entries(rawRadial)) {
        shifted[k] = {
          x: Math.max(0, p.x - minX),
          y: Math.max(0, p.y - minY),
        };
      }
      internalLayout = { positions: shifted };
    } else if (hasAiTiers && dom.table_tiers) {
      // Combine AI-assigned tiers (0..4) with FK parent->child topological constraint
      const tierMap = new Map<string, number>();
      dom.tables.forEach((tName, tIdx) => {
        const rawTier = dom.table_tiers?.[tName];
        const baseTier =
          typeof rawTier === "number" && Number.isFinite(rawTier)
            ? Math.max(0, Math.min(5, Math.round(rawTier)))
            : Math.min(3, Math.floor(tIdx / Math.max(1, Math.ceil(dom.tables.length / 3))));
        tierMap.set(tName, baseTier);
      });

      for (let pass = 0; pass < 3; pass++) {
        for (const l of domLinks) {
          const pTier = tierMap.get(l.parent) ?? 0;
          const cTier = tierMap.get(l.child) ?? 0;
          if (cTier <= pTier && pTier < 5) {
            tierMap.set(l.child, pTier + 1);
          }
        }
      }

      // Group tables by tier and wrap tall columns (>4 tables per column)
      const sortedTiers = [...new Set(tierMap.values())].sort((a, b) => a - b);
      const columns: string[][] = [];
      for (const tierVal of sortedTiers) {
        const tablesInTier = dom.tables.filter((t) => tierMap.get(t) === tierVal);
        const MAX_PER_COL = 4;
        for (let i = 0; i < tablesInTier.length; i += MAX_PER_COL) {
          columns.push(tablesInTier.slice(i, i + MAX_PER_COL));
        }
      }

      const localPos: Record<string, { x: number; y: number }> = {};
      let colX = 0;
      for (const colTables of columns) {
        let rowY = 0;
        let colMaxW = NODE_MIN_WIDTH;
        for (const tName of colTables) {
          const d = dims.get(tName) || { width: 300, height: 220 };
          localPos[tName] = { x: colX, y: rowY };
          rowY += d.height + ROW_GAP;
          if (d.width > colMaxW) colMaxW = d.width;
        }
        colX += colMaxW + COL_GAP;
      }
      internalLayout = { positions: localPos };
    } else if (domLinks.length > 0) {
      internalLayout = layoutConnectedComponentHierarchical(
        dom.tables,
        domLinks,
        dims,
        0,
        0
      );
    } else {
      internalLayout = layoutMasonryGrid(
        dom.tables,
        dims,
        degreeMap,
        0,
        0,
        Math.max(1, Math.min(3, Math.ceil(Math.sqrt(dom.tables.length))))
      );
    }

    // Compute exact bounding box of local positions
    let maxRight = NODE_MIN_WIDTH;
    let maxBottom = 180;
    for (const tName of dom.tables) {
      const p = internalLayout.positions[tName] || { x: 0, y: 0 };
      const d = dims.get(tName) || { width: 300, height: 220 };
      if (p.x + d.width > maxRight) maxRight = p.x + d.width;
      if (p.y + d.height > maxBottom) maxBottom = p.y + d.height;
    }

    const boxWidth = maxRight + DOMAIN_PAD_X * 2;
    const boxHeight = maxBottom + DOMAIN_PAD_TOP + DOMAIN_PAD_BOTTOM;

    return {
      id: `domain-${idx}-${dom.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      domain: dom,
      localPositions: internalLayout.positions,
      boxWidth,
      boxHeight,
    };
  });

  // Pack domain clusters into a balanced 2D bento grid (~16:10 aspect ratio)
  const totalArea = localClusters.reduce(
    (sum, c) => sum + (c.boxWidth + DOMAIN_GAP_X) * (c.boxHeight + DOMAIN_GAP_Y),
    0
  );
  const targetRowWidth = Math.max(
    920,
    Math.min(3200, Math.round(Math.sqrt(totalArea * 1.45)))
  );

  const positions: Record<string, { x: number; y: number }> = {};
  const nodeColors: Record<string, string> = {};
  const nodeDomains: Record<string, string> = {};
  const domainRegions: ErDomainRegion[] = [];

  let cursorX = CANVAS_ORIGIN_X;
  let cursorY = CANVAS_ORIGIN_Y;
  let currentRowHeight = 0;

  for (const cluster of localClusters) {
    if (
      cursorX > CANVAS_ORIGIN_X &&
      cursorX + cluster.boxWidth > CANVAS_ORIGIN_X + targetRowWidth
    ) {
      cursorX = CANVAS_ORIGIN_X;
      cursorY += currentRowHeight + DOMAIN_GAP_Y;
      currentRowHeight = 0;
    }

    const regionX = cursorX;
    const regionY = cursorY;

    for (const tName of cluster.domain.tables) {
      const localPos = cluster.localPositions[tName] || { x: 0, y: 0 };
      positions[tName] = {
        x: Math.round(regionX + DOMAIN_PAD_X + localPos.x),
        y: Math.round(regionY + DOMAIN_PAD_TOP + localPos.y),
      };
      nodeColors[tName] = cluster.domain.color;
      nodeDomains[tName] = cluster.domain.name;
    }

    domainRegions.push({
      id: cluster.id,
      name: cluster.domain.name,
      color: cluster.domain.color,
      x: regionX,
      y: regionY,
      width: cluster.boxWidth,
      height: cluster.boxHeight,
      tableCount: cluster.domain.tables.length,
      reason: cluster.domain.reason,
    });

    cursorX += cluster.boxWidth + DOMAIN_GAP_X;
    if (cluster.boxHeight > currentRowHeight) {
      currentRowHeight = cluster.boxHeight;
    }
  }

  return {
    positions,
    nodeColors,
    nodeDomains,
    domainRegions,
    domains: normalizedDomains,
  };
}

/**
 * Recomputes the bounding boxes of domain regions from current live node positions.
 */
export function computeDomainRegionsFromNodes(
  nodes: Node[],
  domains: ErDomainGroup[],
  viewMode: ErViewMode = "all",
  expandedTables: Set<string> = new Set()
): ErDomainRegion[] {
  if (!domains || domains.length === 0 || nodes.length === 0) return [];
  const nodeMap = new Map<string, Node>(nodes.map((n) => [n.id, n]));
  const PAD_X = 32;
  const PAD_TOP = 54;
  const PAD_BOTTOM = 32;

  const regions: ErDomainRegion[] = [];
  domains.forEach((dom, idx) => {
    const presentNodes = dom.tables
      .map((tName) => nodeMap.get(tName))
      .filter((n): n is Node => Boolean(n));
    if (presentNodes.length === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const n of presentNodes) {
      const schema = n.data?.tableSchema as TableSchema | undefined;
      const d = schema
        ? estimateNodeDimensions(schema, {
            viewMode,
            isExpanded: expandedTables.has(n.id),
          })
        : { width: 290, height: 200 };
      if (n.position.x < minX) minX = n.position.x;
      if (n.position.y < minY) minY = n.position.y;
      if (n.position.x + d.width > maxX) maxX = n.position.x + d.width;
      if (n.position.y + d.height > maxY) maxY = n.position.y + d.height;
    }

    regions.push({
      id: `domain-${idx}-${dom.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      name: dom.name,
      color: dom.color,
      x: Math.round(minX - PAD_X),
      y: Math.round(minY - PAD_TOP),
      width: Math.round(maxX - minX + PAD_X * 2),
      height: Math.round(maxY - minY + PAD_TOP + PAD_BOTTOM),
      tableCount: presentNodes.length,
      reason: dom.reason,
    });
  });

  return regions;
}

/**
 * Computes the exact vertical Y offset (in px relative to the top of a TableNode card)
 * where a column's connection anchor sits. Used by the canvas edge renderer so zero DOM
 * `<Handle>` measurements are required.
 */
export function getColumnAnchorOffsetY(
  table: TableSchema | undefined,
  colName: string,
  viewMode: ErViewMode,
  isExpanded: boolean,
  extraFkCols?: Set<string>
): number {
  const HEADER_ANCHOR_Y = 22;
  if (!table || !colName || colName === "__header" || viewMode === "compact") {
    return HEADER_ANCHOR_Y;
  }
  const analysis = analyzeTableColumns(table, viewMode, isExpanded, extraFkCols);
  const idx = analysis.visibleColumns.findIndex((c) => c.name === colName);
  if (idx < 0) {
    return HEADER_ANCHOR_Y;
  }
  // Header is 42px high + 4px top padding + idx * 28px row height + 14px half-row
  return 42 + 4 + idx * 28 + 14;
}
