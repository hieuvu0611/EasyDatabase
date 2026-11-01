import { useCallback, useMemo, type MutableRefObject } from "react";
import type { Edge, Node } from "@xyflow/react";
import type { TableSchema } from "./erStore";
import {
  estimateNodeDimensions,
  extractColumnFromHandle,
  getColumnAnchorOffsetY,
  NODE_MIN_WIDTH,
  type ErDomainRegion,
  type ErEdgeStyle,
  type ErViewMode,
} from "./erLayout";
import type { TableNodeTopology } from "./TableNode";
import { edgeKind } from "./erCanvasColors";
import { appendEdgeToPath, type ComputedEdgeGeometry } from "./erCanvasGeometry";

export interface NodeMeta {
  width: number;
  height: number;
  color: string;
  domain?: string;
  pkCount: number;
  fkCount: number;
  colCount: number;
  extraFkCols?: Set<string>;
  tableSchema?: TableSchema;
}

export interface BatchedEdgePaths {
  sqlStroke: Path2D;
  sqlArrow: Path2D;
  hasSql: boolean;
  virtualStroke: Path2D;
  virtualArrow: Path2D;
  hasVirtual: boolean;
  inferredStroke: Path2D;
  inferredArrow: Path2D;
  hasInferred: boolean;
}

export function useErSceneTopology({
  nodes,
  edges,
  expandedTables,
  viewMode,
  edgeStyle,
  domainRegions,
  livePosOverrideRef,
}: {
  nodes: Node[];
  edges: Edge[];
  expandedTables: string[];
  viewMode: ErViewMode;
  edgeStyle: ErEdgeStyle;
  domainRegions: ErDomainRegion[];
  livePosOverrideRef: MutableRefObject<Map<string, { x: number; y: number }>>;
}) {
  const expandedSet = useMemo(() => new Set(expandedTables), [expandedTables]);

  // Connectivity-only signature (ignores handle -left/-right flips when dragging a table)
  const edgeConnectivitySig = useMemo(() => {
    let sig = "";
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const srcCol =
        (e.data?.sourceCol as string | undefined) ||
        extractColumnFromHandle(e.sourceHandle);
      const tgtCol =
        (e.data?.targetCol as string | undefined) ||
        extractColumnFromHandle(e.targetHandle);
      sig += `${e.source}:${srcCol}->${e.target}:${tgtCol};`;
    }
    return sig;
  }, [edges]);

  // Reference-stable per-table topology: DOES NOT change when nodes are dragged!
  const topologyByTable = useMemo(() => {
    void edgeConnectivitySig;
    const map = new Map<string, TableNodeTopology>();

    const ensure = (tName: string): TableNodeTopology => {
      let item = map.get(tName);
      if (!item) {
        item = {
          extraFkCols: new Set(),
          connectedCols: new Set(),
          connectedTables: new Set(),
          colsByNeighbor: new Map(),
        };
        map.set(tName, item);
      }
      return item;
    };

    const addNeighborCol = (
      topo: TableNodeTopology,
      nbr: string,
      col: string
    ) => {
      if (!col || col === "__header") return;
      const list = topo.colsByNeighbor.get(nbr);
      if (list) {
        if (!list.includes(col)) list.push(col);
      } else {
        topo.colsByNeighbor.set(nbr, [col]);
      }
    };

    for (const e of edges) {
      const srcTopo = ensure(e.source);
      const tgtTopo = ensure(e.target);
      const srcCol =
        (e.data?.sourceCol as string | undefined) ||
        extractColumnFromHandle(e.sourceHandle);
      const tgtCol =
        (e.data?.targetCol as string | undefined) ||
        extractColumnFromHandle(e.targetHandle);

      if (srcCol && srcCol !== "__header") {
        srcTopo.extraFkCols.add(srcCol);
        srcTopo.connectedCols.add(srcCol);
      }
      srcTopo.connectedTables.add(e.target);
      addNeighborCol(srcTopo, e.target, srcCol);

      if (tgtCol && tgtCol !== "__header") {
        tgtTopo.connectedCols.add(tgtCol);
      }
      tgtTopo.connectedTables.add(e.source);
      addNeighborCol(tgtTopo, e.source, tgtCol);
    }

    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edgeConnectivitySig]);

  // Precompute node dimensions & column anchor Y-offsets (only recomputed when schema/edges/viewMode change)
  const nodeMetaMap = useMemo(() => {
    const map = new Map<
      string,
      {
        width: number;
        height: number;
        color: string;
        domain?: string;
        pkCount: number;
        fkCount: number;
        colCount: number;
        extraFkCols?: Set<string>;
        tableSchema?: TableSchema;
      }
    >();

    for (const n of nodes) {
      const schema = n.data?.tableSchema as TableSchema | undefined;
      const extraFks = topologyByTable.get(n.id)?.extraFkCols;
      const dims = schema
        ? estimateNodeDimensions(schema, {
            viewMode,
            isExpanded: expandedSet.has(n.id),
          })
        : { width: NODE_MIN_WIDTH, height: 180 };
      const cols = schema?.columns || [];
      const pkCount = cols.filter((c) => c.is_pk).length;
      const fkCount =
        (schema?.foreignKeys?.length || 0) + (extraFks ? extraFks.size : 0);

      map.set(n.id, {
        width: NODE_MIN_WIDTH,
        height: dims.height,
        color: (n.data?.color as string) || "",
        domain: n.data?.domain as string | undefined,
        pkCount,
        fkCount,
        colCount: cols.length,
        extraFkCols: extraFks,
        tableSchema: schema,
      });
    }
    return map;
  }, [nodes, topologyByTable, viewMode, expandedSet]);

  const anchorOffsetCache = useMemo(() => {
    const cache = new Map<string, number>();
    for (const e of edges) {
      const srcMeta = nodeMetaMap.get(e.source);
      const tgtMeta = nodeMetaMap.get(e.target);
      const srcCol =
        (e.data?.sourceCol as string | undefined) ||
        extractColumnFromHandle(e.sourceHandle);
      const tgtCol =
        (e.data?.targetCol as string | undefined) ||
        extractColumnFromHandle(e.targetHandle);

      const srcKey = `${e.source}:${srcCol}`;
      if (!cache.has(srcKey)) {
        cache.set(
          srcKey,
          getColumnAnchorOffsetY(
            srcMeta?.tableSchema,
            srcCol,
            viewMode,
            expandedSet.has(e.source),
            srcMeta?.extraFkCols
          )
        );
      }

      const tgtKey = `${e.target}:${tgtCol}`;
      if (!cache.has(tgtKey)) {
        cache.set(
          tgtKey,
          getColumnAnchorOffsetY(
            tgtMeta?.tableSchema,
            tgtCol,
            viewMode,
            expandedSet.has(e.target),
            tgtMeta?.extraFkCols
          )
        );
      }
    }
    return cache;
  }, [edges, nodeMetaMap, viewMode, expandedSet]);

  const computeEdgeGeometries = useCallback(
    (useOverrides: boolean): ComputedEdgeGeometry[] => {
      const posMap = new Map<string, { x: number; y: number }>();
      for (const n of nodes) {
        const override = useOverrides
          ? livePosOverrideRef.current.get(n.id)
          : undefined;
        posMap.set(n.id, override || n.position);
      }

      const list: ComputedEdgeGeometry[] = [];
      for (const e of edges) {
        const srcPos = posMap.get(e.source);
        const tgtPos = posMap.get(e.target);
        if (!srcPos || !tgtPos) continue;

        const srcCol =
          (e.data?.sourceCol as string | undefined) ||
          extractColumnFromHandle(e.sourceHandle);
        const tgtCol =
          (e.data?.targetCol as string | undefined) ||
          extractColumnFromHandle(e.targetHandle);

        const srcOffsetY = anchorOffsetCache.get(`${e.source}:${srcCol}`) ?? 22;
        const tgtOffsetY = anchorOffsetCache.get(`${e.target}:${tgtCol}`) ?? 22;

        const deltaX = tgtPos.x - srcPos.x;
        let sourceSide: "left" | "right" = "right";
        let targetSide: "left" | "right" = "left";

        if (e.source === e.target) {
          sourceSide = "right";
          targetSide = "right";
        } else if (deltaX > 140) {
          sourceSide = "right";
          targetSide = "left";
        } else if (deltaX < -140) {
          sourceSide = "left";
          targetSide = "right";
        } else {
          sourceSide = "right";
          targetSide = "right";
        }

        const sx =
          sourceSide === "right" ? srcPos.x + NODE_MIN_WIDTH : srcPos.x;
        const sy = srcPos.y + srcOffsetY;
        const tx =
          targetSide === "right" ? tgtPos.x + NODE_MIN_WIDTH : tgtPos.x;
        const ty = tgtPos.y + tgtOffsetY;

        const isInferred = Boolean(e.data?.isInferred);
        const isVirtual = Boolean(e.data?.isVirtual);
        // Semantic key ("edge" | "virtual" | "inferred"); resolved to a token colour at draw time.
        const color = edgeKind(isInferred, isVirtual);

        list.push({
          id: e.id,
          source: e.source,
          target: e.target,
          sx,
          sy,
          tx,
          ty,
          sourceSide,
          targetSide,
          color,
          isDashed: isInferred || isVirtual,
          isInferred,
          isVirtual,
        });
      }
      return list;
    },
    [nodes, edges, anchorOffsetCache, livePosOverrideRef]
  );

  // Memoized static edge geometries (0 allocations during pan/zoom!)
  const staticEdgeGeometries = useMemo(
    () => computeEdgeGeometries(false),
    [computeEdgeGeometries]
  );

  // Pre-batched native Path2D objects for all edges (draws 300+ edges in 2 native C++ calls during pan/zoom!)
  const batchedEdgePaths = useMemo(() => {
    if (typeof Path2D === "undefined") return null;
    const sqlStroke = new Path2D();
    const sqlArrow = new Path2D();
    let hasSql = false;

    const virtualStroke = new Path2D();
    const virtualArrow = new Path2D();
    let hasVirtual = false;

    const inferredStroke = new Path2D();
    const inferredArrow = new Path2D();
    let hasInferred = false;

    for (const g of staticEdgeGeometries) {
      if (g.isInferred) {
        appendEdgeToPath(inferredStroke, inferredArrow, g, edgeStyle);
        hasInferred = true;
      } else if (g.isVirtual) {
        appendEdgeToPath(virtualStroke, virtualArrow, g, edgeStyle);
        hasVirtual = true;
      } else {
        appendEdgeToPath(sqlStroke, sqlArrow, g, edgeStyle);
        hasSql = true;
      }
    }

    return {
      sqlStroke,
      sqlArrow,
      hasSql,
      virtualStroke,
      virtualArrow,
      hasVirtual,
      inferredStroke,
      inferredArrow,
      hasInferred,
    };
  }, [staticEdgeGeometries, edgeStyle]);

  // Precomputed world bounding box for MiniMap (0 loops during pan/zoom)
  const staticWorldBounds = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const r of domainRegions) {
      if (r.x < minX) minX = r.x;
      if (r.y < minY) minY = r.y;
      if (r.x + r.width > maxX) maxX = r.x + r.width;
      if (r.y + r.height > maxY) maxY = r.y + r.height;
    }
    for (const n of nodes) {
      const meta = nodeMetaMap.get(n.id);
      const w = meta?.width || NODE_MIN_WIDTH;
      const h = meta?.height || 200;
      if (n.position.x < minX) minX = n.position.x;
      if (n.position.y < minY) minY = n.position.y;
      if (n.position.x + w > maxX) maxX = n.position.x + w;
      if (n.position.y + h > maxY) maxY = n.position.y + h;
    }
    if (!Number.isFinite(minX)) {
      return { minX: 0, minY: 0, maxX: 1000, maxY: 800 };
    }
    const pad = 120;
    return {
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
    };
  }, [nodes, domainRegions, nodeMetaMap]);

  return {
    expandedSet,
    topologyByTable,
    nodeMetaMap,
    computeEdgeGeometries,
    staticEdgeGeometries,
    batchedEdgePaths,
    staticWorldBounds,
  };
}
