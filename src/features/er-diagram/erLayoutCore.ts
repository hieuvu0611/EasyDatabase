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
export const HEADER_HEIGHT = 48;
export const ROW_HEIGHT = 28;
export const FOOTER_HEIGHT = 34;
export const COMPACT_HEIGHT = 76;
export const COL_GAP = 140;
export const ROW_GAP = 48;
export const COMPONENT_GAP = 96;
export const CANVAS_ORIGIN_X = 60;
export const CANVAS_ORIGIN_Y = 60;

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
