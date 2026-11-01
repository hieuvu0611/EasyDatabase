import type { TableSchema } from "./erStore";
import {
  CANVAS_ORIGIN_X,
  CANVAS_ORIGIN_Y,
  COL_GAP,
  COMPONENT_GAP,
  NODE_MIN_WIDTH,
  ROW_GAP,
  estimateNodeDimensions,
  inferImplicitRelationsFromSchema,
  normalizeErLayoutMode,
  normalizeErViewMode,
  type ErViewMode,
  type LayoutOptions,
  type VirtualEdgeSpec,
} from "./erLayoutCore";

export interface DirectedLink {
  parent: string; // referenced table (PK)
  child: string;  // referencing table (FK)
}

export function collectLinks(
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
export function resolveBoundingBoxCollisions(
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
export function layoutMasonryGrid(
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
export function layoutConnectedComponentHierarchical(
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
export function layoutRadialMode(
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

