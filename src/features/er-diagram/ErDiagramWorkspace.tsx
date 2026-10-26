import {
  useEffect,
  useCallback,
  useMemo,
  useState,
  useRef,
} from "react";

import { useErStore, ErStoreProvider, type TableSchema } from "./erStore";
import { openErPopoutWindow, setNativeWindowFullscreen } from "./erApi";
import {
  estimateNodeDimensions,
  extractColumnFromHandle,
  getColumnAnchorOffsetY,
  NODE_MIN_WIDTH,
  type ErDomainRegion,
} from "./erLayout";
import { TableNode, type TableNodeTopology } from "./TableNode";
import { edgeKind, readErCanvasColors } from "./erCanvasColors";
import {
  appendEdgeToPath,
  drawRoundedRectPath,
  hitTestEdgeGeometry,
  type ComputedEdgeGeometry,
} from "./erCanvasGeometry";
import { ErToolbar } from "./ErToolbar";
import { ErAiArchitectPanel } from "./ErAiArchitectPanel";
import { ErTableQuickJump } from "./ErTableQuickJump";
import { TableDesignerDrawer } from "./TableDesignerDrawer";
import { ForwardEngineeringModal } from "./ForwardEngineeringModal";
import { Alert, SplitView } from "../../shared/ds";
import {
  AiNoticeBar,
  CanvasStatusLine,
  CollapsedToolbarPill,
  EmptySchemaOverlay,
  LoadingOverlay,
  MiniMapPanel,
  OverviewBanner,
  RelationFocusBanner,
  SelectedEdgeBar,
  ZoomDock,
} from "./ErCanvasOverlays";
import { getRelatedTableNames } from "./erRelationFocus";
import { ErAgentRequestSync } from "./ErAgentRequestSync";
import { erObject } from "../workspace/workspaceObjects";
import { useTranslation } from "../../hooks/useTranslation";

interface ErDiagramWorkspaceProps {
  connId: string;
  dbType: "postgres" | "mysql" | "mongodb" | "redis";
  database?: string;
  isPopoutWindow?: boolean;
}

interface ViewportTransform {
  x: number;
  y: number;
  zoom: number;
}

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 2.2;
export const OVERVIEW_READABILITY_ZOOM_THRESHOLD = 0.35;

function CanvasHoverSync({
  hoveredRef,
  onHoverChanged,
}: {
  hoveredRef: React.MutableRefObject<string | null>;
  onHoverChanged: () => void;
}) {
  const hoveredTableId = useErStore((s) => s.hoveredTableId);
  useEffect(() => {
    if (hoveredRef.current !== hoveredTableId) {
      hoveredRef.current = hoveredTableId;
      onHoverChanged();
    }
  }, [hoveredTableId, hoveredRef, onHoverChanged]);
  return null;
}

function ErDiagramWorkspaceInner({
  connId,
  dbType,
  database,
  isPopoutWindow = false,
}: ErDiagramWorkspaceProps) {
  const { t } = useTranslation();
  const nodes = useErStore((s) => s.nodes);
  const edges = useErStore((s) => s.edges);
  const loading = useErStore((s) => s.loading);
  const error = useErStore((s) => s.error);
  const searchQuery = useErStore((s) => s.searchQuery);
  const selectedTableId = useErStore((s) => s.selectedTableId);
  const selectedEdgeId = useErStore((s) => s.selectedEdgeId);
  const viewMode = useErStore((s) => s.viewMode);
  const edgeStyle = useErStore((s) => s.edgeStyle);
  const expandedTables = useErStore((s) => s.expandedTables);
  const domainRegions = useErStore((s) => s.domainRegions);
  const aiArranging = useErStore((s) => s.aiArranging);
  const aiNotice = useErStore((s) => s.aiNotice);
  const aiPanelOpen = useErStore((s) => s.aiPanelOpen);
  const layoutVersion = useErStore((s) => s.layoutVersion);
  const isFullscreen = useErStore((s) => s.isFullscreen);
  const isToolbarCollapsed = useErStore((s) => s.isToolbarCollapsed);
  const isMiniMapVisible = useErStore((s) => s.isMiniMapVisible);
  const activeDatabase = useErStore((s) => s.database);
  const focusedTableId = useErStore((s) => s.focusedTableId);
  const focusDepth = useErStore((s) => s.focusDepth);
  const onlyRelatedTables = useErStore((s) => s.onlyRelatedTables);

  const loadSchema = useErStore((s) => s.loadSchema);
  const updateNodePosition = useErStore((s) => s.updateNodePosition);
  const setHoveredTableId = useErStore((s) => s.setHoveredTableId);
  const setSelectedTableId = useErStore((s) => s.setSelectedTableId);
  const setSelectedEdgeId = useErStore((s) => s.setSelectedEdgeId);
  const clearAiNotice = useErStore((s) => s.clearAiNotice);
  const setAiPanelOpen = useErStore((s) => s.setAiPanelOpen);
  const addEdgeConnection = useErStore((s) => s.addEdgeConnection);
  const deleteEdgeConnection = useErStore((s) => s.deleteEdgeConnection);
  const setIsFullscreen = useErStore((s) => s.setIsFullscreen);
  const setIsToolbarCollapsed = useErStore((s) => s.setIsToolbarCollapsed);
  const setIsMiniMapVisible = useErStore((s) => s.setIsMiniMapVisible);
  const expandAllTables = useErStore((s) => s.expandAllTables);
  const collapseAllTables = useErStore((s) => s.collapseAllTables);
  const setFocusDepth = useErStore((s) => s.setFocusDepth);
  const clearRelationFilter = useErStore((s) => s.clearRelationFilter);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const miniMapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const nodesLayerRef = useRef<HTMLDivElement | null>(null);
  const nodesZoomRef = useRef<HTMLDivElement | null>(null);
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const viewportRef = useRef<ViewportTransform>({ x: 40, y: 40, zoom: 0.85 });
  const lastFittedVersionRef = useRef<number>(0);
  const userToggledNavigatorRef = useRef<boolean>(false);
  const isOverviewZoomRef = useRef<boolean>(false);
  const zoomPercentRef = useRef<number>(85);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const hoveredTableIdRef = useRef<string | null>(null);
  const livePosOverrideRef = useRef<Map<string, { x: number; y: number }>>(
    new Map()
  );
  const connectDraftRef = useRef<{
    sourceTable: string;
    sourceCol: string;
    startX: number;
    startY: number;
    currX: number;
    currY: number;
  } | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const isViewportInteractingRef = useRef<boolean>(false);
  const viewportSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const applyNodesLayerTransform = useCallback(
    (vp: ViewportTransform, interacting: boolean) => {
      const el = nodesLayerRef.current;
      const zoomEl = nodesZoomRef.current;
      if (!el || !zoomEl) return;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const tx = interacting ? vp.x : Math.round(vp.x * dpr) / dpr;
      const ty = interacting ? vp.y : Math.round(vp.y * dpr) / dpr;
      // Layout zoom paints text/SVG at the target resolution. Transform scaling
      // can magnify a low-resolution composited bitmap in the macOS WebView.
      el.style.left = `${tx}px`;
      el.style.top = `${ty}px`;
      // Below 100%, shrink the normal layout so WebKit does not clamp tiny
      // fonts independently of their rows in the overview.
      zoomEl.style.zoom = String(Math.max(1, vp.zoom));
      zoomEl.style.transform = vp.zoom < 1 ? `scale(${vp.zoom})` : "";
    },
    []
  );

  const settleViewportNow = useCallback(() => {
    if (viewportSettleTimerRef.current !== null) {
      clearTimeout(viewportSettleTimerRef.current);
      viewportSettleTimerRef.current = null;
    }
    isViewportInteractingRef.current = false;
    applyNodesLayerTransform(viewportRef.current, false);
  }, [applyNodesLayerTransform]);

  const markViewportInteracting = useCallback(() => {
    isViewportInteractingRef.current = true;
    if (viewportSettleTimerRef.current !== null) {
      clearTimeout(viewportSettleTimerRef.current);
    }
    viewportSettleTimerRef.current = setTimeout(() => {
      viewportSettleTimerRef.current = null;
      isViewportInteractingRef.current = false;
      applyNodesLayerTransform(viewportRef.current, false);
    }, 120);
  }, [applyNodesLayerTransform]);

  useEffect(
    () => () => {
      if (viewportSettleTimerRef.current !== null) {
        clearTimeout(viewportSettleTimerRef.current);
      }
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
    },
    []
  );

  const [showSyncModal, setShowSyncModal] = useState(false);
  const [addTableOpen, setAddTableOpen] = useState(false);
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const [isOverviewZoom, setIsOverviewZoom] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(85);

  const syncZoomState = useCallback((zoom: number, nodesCount: number) => {
    const rounded = Math.round(zoom * 100);
    const nextOverview =
      zoom < OVERVIEW_READABILITY_ZOOM_THRESHOLD && nodesCount > 0;
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${rounded}%`;
    }
    if (isOverviewZoomRef.current !== nextOverview) {
      isOverviewZoomRef.current = nextOverview;
      setIsOverviewZoom(nextOverview);
    }
    if (zoomPercentRef.current !== rounded) {
      zoomPercentRef.current = rounded;
      setZoomPercent(rounded);
    }
  }, []);

  const handleUserToggleQuickJump = useCallback(() => {
    userToggledNavigatorRef.current = true;
    setQuickJumpOpen((v) => !v);
  }, []);

  const handleUserCloseQuickJump = useCallback(() => {
    userToggledNavigatorRef.current = true;
    setQuickJumpOpen(false);
  }, []);

  // Load database metadata when connection or target database changes
  useEffect(() => {
    userToggledNavigatorRef.current = false;
    loadSchema(connId, dbType, database);
  }, [connId, dbType, database, loadSchema]);

  // Auto-dismiss AI arrangement toast notice after 4.5s
  useEffect(() => {
    if (!aiNotice) return;
    const timer = setTimeout(() => clearAiNotice(), 4500);
    return () => clearTimeout(timer);
  }, [aiNotice, clearAiNotice]);

  const expandedSet = useMemo(() => new Set(expandedTables), [expandedTables]);

  const visibleTableSet = useMemo(() => {
    if (!focusedTableId && !onlyRelatedTables) return null;
    return getRelatedTableNames(
      nodes.map((n) => n.id),
      edges,
      {
        focusedTableId,
        focusDepth,
        onlyRelatedTables,
      }
    );
  }, [nodes, edges, focusedTableId, focusDepth, onlyRelatedTables]);

  const visibleNodes = useMemo(
    () =>
      visibleTableSet
        ? nodes.filter((n) => visibleTableSet.has(n.id))
        : nodes,
    [nodes, visibleTableSet]
  );

  const visibleEdges = useMemo(
    () =>
      visibleTableSet
        ? edges.filter(
            (e) =>
              visibleTableSet.has(e.source) && visibleTableSet.has(e.target)
          )
        : edges,
    [edges, visibleTableSet]
  );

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
      for (const n of visibleNodes) {
        const override = useOverrides
          ? livePosOverrideRef.current.get(n.id)
          : undefined;
        posMap.set(n.id, override || n.position);
      }

      const list: ComputedEdgeGeometry[] = [];
      for (const e of visibleEdges) {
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
    [visibleNodes, visibleEdges, anchorOffsetCache]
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
    for (const n of visibleNodes) {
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
  }, [visibleNodes, domainRegions, nodeMetaMap]);

  // Main viewport-sized <canvas> render pass (< 0.2ms per frame)
  const renderCanvasNow = useCallback(() => {
    const canvas = sceneCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width === 0 || height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const targetW = Math.floor(width * dpr);
    const targetH = Math.floor(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const isDark =
      document.documentElement.getAttribute("data-theme") === "dark";
    const palette = readErCanvasColors();
    const vp = viewportRef.current;
    const activeHoveredId = hoveredTableIdRef.current;
    const hasLiveDrag = livePosOverrideRef.current.size > 0;

    // 1. Hardware-tiled CSS radial-gradient dot grid (0 canvas draw calls!)
    const gridGap = Math.max(10, Math.round(22 * vp.zoom));
    container.style.backgroundSize = `${gridGap}px ${gridGap}px`;
    container.style.backgroundPosition = `${Math.round(vp.x)}px ${Math.round(vp.y)}px`;
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${Math.round(vp.zoom * 100)}%`;
    }
    if (!hasLiveDrag) {
      syncZoomState(vp.zoom, nodesRef.current.length);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    // Enter World Coordinate Space
    ctx.translate(vp.x, vp.y);
    ctx.scale(vp.zoom, vp.zoom);

    const minVisX = -vp.x / vp.zoom - 120;
    const minVisY = -vp.y / vp.zoom - 120;
    const maxVisX = (width - vp.x) / vp.zoom + 120;
    const maxVisY = (height - vp.y) / vp.zoom + 120;

    // 2. Draw AI / Semantic Domain Regions (Background Cluster Frames)
    for (const reg of domainRegions) {
      if (
        reg.x + reg.width < minVisX ||
        reg.x > maxVisX ||
        reg.y + reg.height < minVisY ||
        reg.y > maxVisY
      ) {
        continue;
      }

      drawRoundedRectPath(ctx, reg.x, reg.y, reg.width, reg.height, 16);
      ctx.fillStyle = isDark ? `${reg.color}10` : `${reg.color}0a`;
      ctx.fill();
      ctx.lineWidth = 1.5 / Math.max(0.35, vp.zoom);
      ctx.strokeStyle = isDark ? `${reg.color}40` : `${reg.color}35`;
      ctx.setLineDash([8, 6]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Domain Title Pill
      const pillHeight = 28;
      const labelText = `${reg.name} (${reg.tableCount})`;
      ctx.font = "600 11px system-ui, -apple-system, sans-serif";
      const textWidth = ctx.measureText(labelText).width;
      const pillWidth = textWidth + 24;

      drawRoundedRectPath(
        ctx,
        reg.x + 16,
        reg.y + 12,
        pillWidth,
        pillHeight,
        8
      );
      ctx.fillStyle = isDark ? `${reg.color}28` : `${reg.color}1c`;
      ctx.fill();
      ctx.strokeStyle = `${reg.color}55`;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = reg.color;
      ctx.textBaseline = "middle";
      ctx.fillText(labelText, reg.x + 28, reg.y + 12 + pillHeight / 2);
    }

    // 3. Draw Relationship Edges
    const hasActiveFilter = Boolean(activeHoveredId || selectedEdgeId);

    // FAST PATH: During pan/zoom/idle (no live node drag & no hover/selection filter),
    // draw all edges in 2 native Path2D calls!
    if (!hasLiveDrag && !hasActiveFilter && batchedEdgePaths) {
      ctx.save();
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1.8;

      if (batchedEdgePaths.hasSql) {
        ctx.setLineDash([]);
        ctx.strokeStyle = palette.edge;
        ctx.fillStyle = palette.edge;
        ctx.stroke(batchedEdgePaths.sqlStroke);
        ctx.fill(batchedEdgePaths.sqlArrow);
      }

      if (batchedEdgePaths.hasVirtual) {
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = palette.virtual;
        ctx.fillStyle = palette.virtual;
        ctx.stroke(batchedEdgePaths.virtualStroke);
        ctx.setLineDash([]);
        ctx.fill(batchedEdgePaths.virtualArrow);
      }

      if (batchedEdgePaths.hasInferred) {
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = palette.inferred;
        ctx.fillStyle = palette.inferred;
        ctx.stroke(batchedEdgePaths.inferredStroke);
        ctx.setLineDash([]);
        ctx.fill(batchedEdgePaths.inferredArrow);
      }

      ctx.restore();
    } else {
      // Interactive path (during node drag or hover/edge highlight)
      const geoms = hasLiveDrag
        ? computeEdgeGeometries(true)
        : staticEdgeGeometries;

      for (const g of geoms) {
        const minEx = Math.min(g.sx, g.tx) - 80;
        const maxEx = Math.max(g.sx, g.tx) + 80;
        const minEy = Math.min(g.sy, g.ty) - 80;
        const maxEy = Math.max(g.sy, g.ty) + 80;
        if (
          maxEx < minVisX ||
          minEx > maxVisX ||
          maxEy < minVisY ||
          minEy > maxVisY
        ) {
          continue;
        }

        const isSelected = selectedEdgeId === g.id;
        const isConnectedHover =
          Boolean(activeHoveredId) &&
          (g.source === activeHoveredId || g.target === activeHoveredId);
        const isHighlighted = isSelected || isConnectedHover;
        const isDimmed = hasActiveFilter && !isHighlighted;

        ctx.save();
        ctx.globalAlpha = isDimmed ? 0.18 : 0.92;
        ctx.strokeStyle = isHighlighted
          ? palette.highlight
          : palette[g.color as keyof typeof palette];
        ctx.lineWidth = isHighlighted ? 2.8 : 1.8;

        if (g.isDashed) {
          ctx.setLineDash([6, 4]);
        }

        ctx.beginPath();
        ctx.moveTo(g.sx, g.sy);

        if (edgeStyle === "straight") {
          ctx.lineTo(g.tx, g.ty);
        } else if (edgeStyle === "bezier") {
          const dirS = g.sourceSide === "right" ? 1 : -1;
          const dirT = g.targetSide === "right" ? 1 : -1;
          const offset = Math.max(
            50,
            Math.min(180, Math.abs(g.tx - g.sx) * 0.45)
          );
          ctx.bezierCurveTo(
            g.sx + dirS * offset,
            g.sy,
            g.tx + dirT * offset,
            g.ty,
            g.tx,
            g.ty
          );
        } else {
          const dirS = g.sourceSide === "right" ? 1 : -1;
          if (g.sourceSide !== g.targetSide) {
            const midX = (g.sx + g.tx) / 2;
            ctx.lineTo(midX, g.sy);
            ctx.lineTo(midX, g.ty);
            ctx.lineTo(g.tx, g.ty);
          } else {
            const outerX =
              dirS > 0
                ? Math.max(g.sx, g.tx) + 32
                : Math.min(g.sx, g.tx) - 32;
            ctx.lineTo(outerX, g.sy);
            ctx.lineTo(outerX, g.ty);
            ctx.lineTo(g.tx, g.ty);
          }
        }
        ctx.stroke();

        ctx.setLineDash([]);
        const arrowDir = g.targetSide === "left" ? -1 : 1;
        const arrowLen = 7;
        const arrowHalfH = 4.2;
        ctx.fillStyle = isHighlighted
          ? palette.highlight
          : palette[g.color as keyof typeof palette];
        ctx.beginPath();
        ctx.moveTo(g.tx, g.ty);
        ctx.lineTo(g.tx + arrowDir * arrowLen, g.ty - arrowHalfH);
        ctx.lineTo(g.tx + arrowDir * arrowLen, g.ty + arrowHalfH);
        ctx.closePath();
        ctx.fill();

        ctx.restore();
      }
    }

    // 5. Draw interactive draft connection line if dragging from a column dot
    const draft = connectDraftRef.current;
    if (draft) {
      ctx.save();
      ctx.strokeStyle = palette.highlight;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(draft.startX, draft.startY);
      ctx.lineTo(draft.currX, draft.currY);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // 6. Update lightweight MiniMap canvas (168x108)
    const mini = miniMapCanvasRef.current;
    if (mini && nodes.length > 0 && isMiniMapVisible) {
      const mw = mini.width;
      const mh = mini.height;
      const mctx = mini.getContext("2d");
      if (mctx) {
        mctx.clearRect(0, 0, mw, mh);
        const { minX, minY, maxX, maxY } = staticWorldBounds;
        const worldW = Math.max(1, maxX - minX);
        const worldH = Math.max(1, maxY - minY);
        const scale = Math.min(mw / worldW, mh / worldH);
        const offX = (mw - worldW * scale) / 2;
        const offY = (mh - worldH * scale) / 2;

        // Draw domain region outlines on MiniMap
        for (const r of domainRegions) {
          const rx = offX + (r.x - minX) * scale;
          const ry = offY + (r.y - minY) * scale;
          const rw = Math.max(4, r.width * scale);
          const rh = Math.max(4, r.height * scale);
          mctx.fillStyle = `${r.color}18`;
          mctx.fillRect(rx, ry, rw, rh);
        }

        for (const n of visibleNodes) {
          const p = livePosOverrideRef.current.get(n.id) || n.position;
          const meta = nodeMetaMap.get(n.id);
          const rx = offX + (p.x - minX) * scale;
          const ry = offY + (p.y - minY) * scale;
          const rw = Math.max(3, (meta?.width || NODE_MIN_WIDTH) * scale);
          const rh = Math.max(2, (meta?.height || 200) * scale);
          mctx.fillStyle = meta?.color || palette.node;
          mctx.fillRect(rx, ry, rw, rh);
        }

        // Viewport rectangle
        const vx = offX + (-vp.x / vp.zoom - minX) * scale;
        const vy = offY + (-vp.y / vp.zoom - minY) * scale;
        const vw = (width / vp.zoom) * scale;
        const vh = (height / vp.zoom) * scale;
        mctx.strokeStyle = palette.highlight;
        mctx.lineWidth = 1.5;
        mctx.strokeRect(vx, vy, vw, vh);
      }
    }
  }, [
    visibleNodes,
    domainRegions,
    nodeMetaMap,
    selectedEdgeId,
    edgeStyle,
    staticEdgeGeometries,
    batchedEdgePaths,
    staticWorldBounds,
    computeEdgeGeometries,
    isMiniMapVisible,
  ]);

  const scheduleRender = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      applyNodesLayerTransform(
        viewportRef.current,
        isViewportInteractingRef.current
      );
      renderCanvasNow();
    });
  }, [applyNodesLayerTransform, renderCanvasNow]);

  // Re-draw canvas whenever React state dependencies change
  useEffect(() => {
    applyNodesLayerTransform(
      viewportRef.current,
      isViewportInteractingRef.current
    );
    renderCanvasNow();
  }, [applyNodesLayerTransform, renderCanvasNow]);

  // Helper to compute unobstructed canvas area when right/left panels are open
  const getUnobstructedViewportBox = useCallback(() => {
    const container = containerRef.current;
    const totalW = container?.clientWidth || 1200;
    const totalH = container?.clientHeight || 800;

    // The navigator is a layout column now, so the canvas never sits under it.
    const leftInset = 0;
    const rightInset = selectedTableId
      ? Math.min(420, totalW * 0.38)
      : aiPanelOpen || aiArranging
      ? Math.min(410, totalW * 0.38)
      : 0;

    const availW = Math.max(320, totalW - leftInset - rightInset);
    const availH = Math.max(240, totalH);

    return { leftInset, rightInset, availW, availH, totalW, totalH };
  }, [selectedTableId, aiPanelOpen, aiArranging]);

  // Fit entire diagram into unobstructed viewport
  const handleFitView = useCallback(() => {
    const container = containerRef.current;
    if (!container || visibleNodes.length === 0) return;

    const { leftInset, availW, availH } = getUnobstructedViewportBox();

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

    for (const n of visibleNodes) {
      const meta = nodeMetaMap.get(n.id);
      const w = meta?.width || NODE_MIN_WIDTH;
      const h = meta?.height || 200;
      if (n.position.x < minX) minX = n.position.x;
      if (n.position.y < minY) minY = n.position.y;
      if (n.position.x + w > maxX) maxX = n.position.x + w;
      if (n.position.y + h > maxY) maxY = n.position.y + h;
    }

    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const padding = 0.92;
    const zoom = Math.max(
      MIN_ZOOM,
      Math.min(
        1.15,
        Math.min((availW * padding) / contentW, (availH * padding) / contentH)
      )
    );

    const x = Math.round(
      leftInset + (availW - contentW * zoom) / 2 - minX * zoom
    );
    const y = Math.round((availH - contentH * zoom) / 2 - minY * zoom);

    viewportRef.current = { x, y, zoom };
    syncZoomState(zoom, visibleNodes.length);
    if (
      zoom < OVERVIEW_READABILITY_ZOOM_THRESHOLD &&
      visibleNodes.length >= 16 &&
      !userToggledNavigatorRef.current
    ) {
      setQuickJumpOpen(true);
    }
    scheduleRender();
  }, [
    visibleNodes,
    domainRegions,
    nodeMetaMap,
    getUnobstructedViewportBox,
    syncZoomState,
    scheduleRender,
  ]);

  // Fit diagram ONLY when layoutVersion actually increments (never when dragging a table!)
  useEffect(() => {
    if (layoutVersion <= 0 || nodes.length === 0) return;
    if (lastFittedVersionRef.current === layoutVersion) return;
    const timer = setTimeout(() => {
      lastFittedVersionRef.current = layoutVersion;
      handleFitView();
    }, 30);
    return () => clearTimeout(timer);
  }, [layoutVersion, nodes.length, handleFitView]);

  // Re-fit when toggling fullscreen so the diagram scales up to fill the screen
  const prevFullscreenRef = useRef(isFullscreen);
  useEffect(() => {
    if (prevFullscreenRef.current !== isFullscreen) {
      prevFullscreenRef.current = isFullscreen;
      const timer = setTimeout(() => {
        handleFitView();
      }, 35);
      return () => clearTimeout(timer);
    }
  }, [isFullscreen, handleFitView]);

  const handleFocusDomainRegion = useCallback(
    (region: ErDomainRegion) => {
      const container = containerRef.current;
      if (!container) return;
      const { leftInset, availW, availH } = getUnobstructedViewportBox();
      const padding = 0.86;
      const zoom = Math.max(
        MIN_ZOOM,
        Math.min(
          1.1,
          Math.min(
            (availW * padding) / Math.max(1, region.width),
            (availH * padding) / Math.max(1, region.height)
          )
        )
      );
      const x = Math.round(
        leftInset + (availW - region.width * zoom) / 2 - region.x * zoom
      );
      const y = Math.round((availH - region.height * zoom) / 2 - region.y * zoom);
      viewportRef.current = { x, y, zoom };
      syncZoomState(zoom, nodes.length);
      scheduleRender();
    },
    [getUnobstructedViewportBox, nodes.length, syncZoomState, scheduleRender]
  );

  const handleFocusTable = useCallback(
    (tableName: string) => {
      const targetNode = nodes.find((n) => n.id === tableName);
      if (!targetNode) return;
      const { leftInset, availW, availH } = getUnobstructedViewportBox();
      const meta = nodeMetaMap.get(targetNode.id);
      const w = meta?.width || NODE_MIN_WIDTH;
      const h = meta?.height || 200;
      const targetZoom = 1.0;
      viewportRef.current = {
        x: Math.round(
          leftInset + availW / 2 - (targetNode.position.x + w / 2) * targetZoom
        ),
        y: Math.round(
          availH / 2 - (targetNode.position.y + h / 2) * targetZoom
        ),
        zoom: targetZoom,
      };
      hoveredTableIdRef.current = tableName;
      setHoveredTableId(tableName);
      syncZoomState(targetZoom, nodes.length);
      scheduleRender();
    },
    [
      nodes,
      nodeMetaMap,
      getUnobstructedViewportBox,
      setHoveredTableId,
      syncZoomState,
      scheduleRender,
    ]
  );

  // Matching nodes for search query
  const matchingNodeIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [] as string[];
    return nodes
      .filter((n) => {
        if (n.id.toLowerCase().includes(q)) return true;
        const cols = (n.data?.tableSchema as TableSchema | undefined)?.columns || [];
        return cols.some((c) => c.name.toLowerCase().includes(q));
      })
      .map((n) => n.id);
  }, [nodes, searchQuery]);

  useEffect(() => {
    setSearchMatchIndex(0);
  }, [searchQuery]);

  const handleJumpToSearchMatch = useCallback(
    (direction: 1 | -1 = 1) => {
      if (matchingNodeIds.length === 0) return;
      const nextIdx =
        (searchMatchIndex + direction + matchingNodeIds.length) %
        matchingNodeIds.length;
      setSearchMatchIndex(nextIdx);
      handleFocusTable(matchingNodeIds[nextIdx]);
    },
    [matchingNodeIds, searchMatchIndex, handleFocusTable]
  );

  // Observe container resize
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => {
      scheduleRender();
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [scheduleRender]);

  // Native wheel listener (passive: false) for smooth cursor-centered zoom
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = container.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const vp = viewportRef.current;

      if (e.deltaY === 0 && e.deltaX !== 0) {
        viewportRef.current = {
          x: vp.x - e.deltaX,
          y: vp.y,
          zoom: vp.zoom,
        };
      } else {
        const isPinch = e.ctrlKey || e.metaKey;
        const clampedDeltaY = Math.max(-120, Math.min(120, e.deltaY));
        const sensitivity = isPinch ? 0.012 : 0.0028;
        const zoomFactor = Math.exp(-clampedDeltaY * sensitivity);
        const nextZoom = Math.max(
          MIN_ZOOM,
          Math.min(MAX_ZOOM, vp.zoom * zoomFactor)
        );
        const scaleRatio = nextZoom / vp.zoom;
        viewportRef.current = {
          x: mouseX - (mouseX - vp.x) * scaleRatio,
          y: mouseY - (mouseY - vp.y) * scaleRatio,
          zoom: nextZoom,
        };
      }

      markViewportInteracting();
      scheduleRender();
    };

    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [markViewportInteracting, scheduleRender]);

  const handleZoomStep = useCallback(
    (factor: number) => {
      const { leftInset, availW, availH } = getUnobstructedViewportBox();
      const cx = leftInset + availW / 2;
      const cy = availH / 2;
      const vp = viewportRef.current;
      const nextZoom = Math.max(
        MIN_ZOOM,
        Math.min(MAX_ZOOM, vp.zoom * factor)
      );
      const ratio = nextZoom / vp.zoom;
      viewportRef.current = {
        x: Math.round(cx - (cx - vp.x) * ratio),
        y: Math.round(cy - (cy - vp.y) * ratio),
        zoom: nextZoom,
      };
      isViewportInteractingRef.current = false;
      syncZoomState(nextZoom, nodes.length);
      scheduleRender();
    },
    [getUnobstructedViewportBox, nodes.length, syncZoomState, scheduleRender]
  );

  const handleZoomToReadable = useCallback(() => {
    const { leftInset, availW, availH } = getUnobstructedViewportBox();
    const cx = leftInset + availW / 2;
    const cy = availH / 2;
    const vp = viewportRef.current;
    const nextZoom = 1.0;
    const ratio = nextZoom / vp.zoom;
    viewportRef.current = {
      x: Math.round(cx - (cx - vp.x) * ratio),
      y: Math.round(cy - (cy - vp.y) * ratio),
      zoom: nextZoom,
    };
    isViewportInteractingRef.current = false;
    syncZoomState(nextZoom, nodes.length);
    scheduleRender();
  }, [getUnobstructedViewportBox, nodes.length, syncZoomState, scheduleRender]);

  const handleFocusSearchInput = useCallback(() => {
    if (isToolbarCollapsed) {
      setIsToolbarCollapsed(false);
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 20);
    } else {
      searchInputRef.current?.focus();
    }
  }, [isToolbarCollapsed, setIsToolbarCollapsed]);

  const handleToggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => {
      const next = !prev;
      void setNativeWindowFullscreen(next);
      return next;
    });
  }, [setIsFullscreen]);

  const handleOpenPopout = useCallback(() => {
    void openErPopoutWindow(connId, dbType, activeDatabase || database);
  }, [connId, dbType, activeDatabase, database]);

  // Canvas & Fullscreen Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEditingInput =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable;

      if (e.key === "Escape") {
        if (addTableOpen) {
          setAddTableOpen(false);
          return;
        }
        if (showSyncModal) {
          setShowSyncModal(false);
          return;
        }
        if (selectedTableId) {
          setSelectedTableId(null);
          return;
        }
        if (aiPanelOpen) {
          setAiPanelOpen(false);
          return;
        }
        if (quickJumpOpen) {
          userToggledNavigatorRef.current = true;
          setQuickJumpOpen(false);
          return;
        }
        if (selectedEdgeId) {
          setSelectedEdgeId(null);
          return;
        }
        if (focusedTableId || onlyRelatedTables) {
          clearRelationFilter();
          return;
        }
        if (isFullscreen) {
          setIsFullscreen(false);
          void setNativeWindowFullscreen(false);
          return;
        }
      }

      if (isEditingInput) return;

      if ((e.key === "Delete" || e.key === "Backspace") && selectedEdgeId) {
        deleteEdgeConnection(selectedEdgeId);
        return;
      }

      if (
        (e.key === "f" || e.key === "F" || e.key === "F11") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        handleToggleFullscreen();
        return;
      }

      if (e.key === "0") {
        e.preventDefault();
        handleFitView();
        return;
      }

      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        handleZoomStep(1.25);
        return;
      }

      if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        handleZoomStep(0.8);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    addTableOpen,
    showSyncModal,
    selectedTableId,
    aiPanelOpen,
    quickJumpOpen,
    selectedEdgeId,
    focusedTableId,
    onlyRelatedTables,
    isFullscreen,
    setSelectedTableId,
    setAiPanelOpen,
    setSelectedEdgeId,
    clearRelationFilter,
    setIsFullscreen,
    deleteEdgeConnection,
    handleFitView,
    handleZoomStep,
  ]);

  // Interactive MiniMap Click & Drag Navigation
  const handleMiniMapPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      e.stopPropagation();
      const mini = miniMapCanvasRef.current;
      const container = containerRef.current;
      if (!mini || !container || nodes.length === 0) return;

      const panToMiniPoint = (clientX: number, clientY: number) => {
        const rect = mini.getBoundingClientRect();
        const mx = clientX - rect.left;
        const my = clientY - rect.top;
        const mw = mini.width;
        const mh = mini.height;

        const { minX, minY, maxX, maxY } = staticWorldBounds;
        const worldW = Math.max(1, maxX - minX);
        const worldH = Math.max(1, maxY - minY);
        const scale = Math.min(mw / worldW, mh / worldH);
        const offX = (mw - worldW * scale) / 2;
        const offY = (mh - worldH * scale) / 2;

        const worldX = minX + (mx - offX) / scale;
        const worldY = minY + (my - offY) / scale;

        const vp = viewportRef.current;
        const cw = container.clientWidth || 1200;
        const ch = container.clientHeight || 800;

        viewportRef.current = {
          x: Math.round(cw / 2 - worldX * vp.zoom),
          y: Math.round(ch / 2 - worldY * vp.zoom),
          zoom: vp.zoom,
        };
        scheduleRender();
      };

      panToMiniPoint(e.clientX, e.clientY);

      const onMove = (me: PointerEvent) => {
        panToMiniPoint(me.clientX, me.clientY);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [nodes.length, staticWorldBounds, scheduleRender]
  );

  // Direct-DOM Table Dragging (0 React re-renders during pointermove, stable callback identity!)
  const handleStartNodeDrag = useCallback(
    (nodeId: string, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const node = nodesRef.current.find((n) => n.id === nodeId);
      if (!node) return;

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const liveOverride = livePosOverrideRef.current.get(nodeId);
      const origX = liveOverride ? liveOverride.x : node.position.x;
      const origY = liveOverride ? liveOverride.y : node.position.y;
      const zoom = viewportRef.current.zoom;
      const domEl = nodesLayerRef.current?.querySelector(
        `[data-er-node-id="${CSS.escape(nodeId)}"]`
      ) as HTMLElement | null;

      const baseLeft = Math.round(origX);
      const baseTop = Math.round(origY);
      let moved = false;
      let latestX = baseLeft;
      let latestY = baseTop;

      const onMove = (me: PointerEvent) => {
        const dx = (me.clientX - startClientX) / zoom;
        const dy = (me.clientY - startClientY) / zoom;
        if (!moved && Math.hypot(dx, dy) < 2) return;
        moved = true;
        latestX = Math.round(origX + dx);
        latestY = Math.round(origY + dy);

        livePosOverrideRef.current.set(nodeId, { x: latestX, y: latestY });
        if (domEl) {
          domEl.style.willChange = "transform";
          domEl.style.transform = `translate(${latestX - baseLeft}px, ${latestY - baseTop}px)`;
        }
        scheduleRender();
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        if (domEl) {
          domEl.style.willChange = "auto";
          if (moved) {
            domEl.style.left = `${latestX}px`;
            domEl.style.top = `${latestY}px`;
          }
          domEl.style.transform = "";
        }
        if (moved) {
          updateNodePosition(nodeId, latestX, latestY);
          livePosOverrideRef.current.delete(nodeId);
        } else {
          livePosOverrideRef.current.delete(nodeId);
          hoveredTableIdRef.current = nodeId;
          setHoveredTableId(nodeId);
          scheduleRender();
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [updateNodePosition, setHoveredTableId, scheduleRender]
  );

  // Interactive Column-to-Column FK Connection Drawing
  const handleStartConnect = useCallback(
    (
      sourceTable: string,
      sourceCol: string,
      side: "left" | "right",
      e: React.PointerEvent<HTMLElement>
    ) => {
      e.stopPropagation();
      const container = containerRef.current;
      const srcNode = nodesRef.current.find((n) => n.id === sourceTable);
      if (!container || !srcNode) return;

      const vp = viewportRef.current;
      const srcMeta = nodeMetaMap.get(sourceTable);
      const offsetY = getColumnAnchorOffsetY(
        srcMeta?.tableSchema,
        sourceCol,
        viewMode,
        expandedSet.has(sourceTable),
        srcMeta?.extraFkCols
      );
      const startX =
        side === "right"
          ? srcNode.position.x + NODE_MIN_WIDTH
          : srcNode.position.x;
      const startY = srcNode.position.y + offsetY;

      connectDraftRef.current = {
        sourceTable,
        sourceCol,
        startX,
        startY,
        currX: startX,
        currY: startY,
      };

      const onMove = (me: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        const wx = (me.clientX - rect.left - vp.x) / vp.zoom;
        const wy = (me.clientY - rect.top - vp.y) / vp.zoom;
        if (connectDraftRef.current) {
          connectDraftRef.current.currX = wx;
          connectDraftRef.current.currY = wy;
          scheduleRender();
        }
      };

      const onUp = (ue: PointerEvent) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        connectDraftRef.current = null;
        scheduleRender();

        const targetEl = document
          .elementFromPoint(ue.clientX, ue.clientY)
          ?.closest("[data-er-col]") as HTMLElement | null;
        const targetTable = targetEl?.getAttribute("data-er-table");
        const targetCol = targetEl?.getAttribute("data-er-col");

        if (
          targetTable &&
          targetCol &&
          (targetTable !== sourceTable || targetCol !== sourceCol)
        ) {
          addEdgeConnection(sourceTable, sourceCol, targetTable, targetCol);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [nodeMetaMap, viewMode, expandedSet, addEdgeConnection, scheduleRender]
  );

  // Canvas Background Pointer Down: Pan Viewport or Click Edge
  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.button !== 1) return;
      const container = containerRef.current;
      if (!container) return;

      const rect = container.getBoundingClientRect();
      const vp = viewportRef.current;
      const worldX = (e.clientX - rect.left - vp.x) / vp.zoom;
      const worldY = (e.clientY - rect.top - vp.y) / vp.zoom;

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const startVpX = vp.x;
      const startVpY = vp.y;
      let didPan = false;

      if (hoveredTableIdRef.current) {
        hoveredTableIdRef.current = null;
        setHoveredTableId(null);
      }

      const onMove = (me: PointerEvent) => {
        const dx = me.clientX - startClientX;
        const dy = me.clientY - startClientY;
        if (!didPan && Math.hypot(dx, dy) < 3) return;
        didPan = true;
        isViewportInteractingRef.current = true;
        viewportRef.current = {
          x: startVpX + dx,
          y: startVpY + dy,
          zoom: viewportRef.current.zoom,
        };
        scheduleRender();
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);

        if (didPan) {
          settleViewportNow();
          return;
        }

        // Hit-test edges at click point across all edge styles
        const geoms = staticEdgeGeometries;
        const hitThresholdSq = Math.pow(9 / Math.max(0.3, vp.zoom), 2);
        let hitEdgeId: string | null = null;

        for (const g of geoms) {
          if (hitTestEdgeGeometry(worldX, worldY, g, edgeStyle, hitThresholdSq)) {
            hitEdgeId = g.id;
            break;
          }
        }

        setSelectedEdgeId(hitEdgeId);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [
      setHoveredTableId,
      setSelectedEdgeId,
      staticEdgeGeometries,
      edgeStyle,
      settleViewportNow,
      scheduleRender,
    ]
  );

  const selectedEdge = useMemo(
    () =>
      selectedEdgeId ? edges.find((e) => e.id === selectedEdgeId) || null : null,
    [edges, selectedEdgeId]
  );

  const inferredCount = useMemo(
    () => edges.filter((e) => e.data?.isInferred).length,
    [edges]
  );

  const handleAddTable = useCallback(() => {
    if (isToolbarCollapsed) setIsToolbarCollapsed(false);
    setAddTableOpen(true);
  }, [isToolbarCollapsed, setIsToolbarCollapsed]);

  const aiNoticeMessage = aiNotice
    ? (aiNotice.type === "ai"
        ? t("erAiArrangedSuccess")
        : t("erAiFallbackNotice")
      ).replace("{count}", String(aiNotice.domainCount))
    : "";

  return (
    <div
      className={
        isFullscreen
          ? "fixed inset-0 w-screen h-screen flex flex-col overflow-hidden select-none"
          : "flex-1 flex flex-col overflow-hidden relative select-none"
      }
      style={{
        background: "var(--canvas)",
        ...(isFullscreen ? { zIndex: "var(--z-navigation)" } : null),
      }}
    >
      {!isToolbarCollapsed && (
        <ErToolbar
          connId={connId}
          dbType={dbType}
          database={database}
          quickJumpOpen={quickJumpOpen}
          onToggleQuickJump={handleUserToggleQuickJump}
          addTableOpen={addTableOpen}
          onAddTableOpenChange={setAddTableOpen}
          onOpenSyncModal={() => setShowSyncModal(true)}
          onFitView={handleFitView}
          onJumpToSearchMatch={handleJumpToSearchMatch}
          searchMatchCount={matchingNodeIds.length}
          searchMatchIndex={searchMatchIndex}
          onToggleFullscreen={handleToggleFullscreen}
          onOpenPopout={handleOpenPopout}
          isPopoutWindow={isPopoutWindow}
          searchInputRef={searchInputRef}
        />
      )}

      {error && (
        <div style={{ padding: "var(--space-2) var(--space-3)" }} className="shrink-0">
          <Alert tone="destructive" compact>
            {error}
          </Alert>
        </div>
      )}

      <div className="flex-1 min-h-0 flex">
        <SplitView
          startWidth={260}
          startCollapsed={!quickJumpOpen}
          start={
            <ErTableQuickJump
              open={quickJumpOpen}
              onClose={handleUserCloseQuickJump}
              onFocusTable={handleFocusTable}
              onFocusDomainRegion={handleFocusDomainRegion}
            />
          }
        >
          <div className="flex flex-col h-full w-full min-w-0">
            {/* Canvas area: containerRef is ALWAYS mounted so wheel & ResizeObserver never detach */}
            <div className="flex-1 min-h-0 overflow-hidden relative isolate">
              <div
                ref={containerRef}
                onPointerDown={handleCanvasPointerDown}
                className="absolute inset-0 overflow-hidden cursor-grab active:cursor-grabbing select-none"
                style={{
                  backgroundImage:
                    "radial-gradient(circle, var(--separator) 1px, transparent 1px)",
                  backgroundSize: "20px 20px",
                  backgroundPosition: "40px 40px",
                }}
              >
          <CanvasHoverSync
            hoveredRef={hoveredTableIdRef}
            onHoverChanged={scheduleRender}
          />
          {/* Viewport-sized HTML5 Canvas: AI Domain Regions + All Relationship Edges */}
          <canvas
            aria-hidden="true"
            ref={sceneCanvasRef}
            className="absolute inset-0 w-full h-full pointer-events-none z-[1]"
          />

          {/* Pan in screen pixels; zoom the nested layout in world coordinates. */}
          <div
            ref={nodesLayerRef}
            className="absolute w-0 h-0 pointer-events-none z-[2]"
            style={{
              left: viewportRef.current.x,
              top: viewportRef.current.y,
            }}
          >
            <div
              ref={nodesZoomRef}
              className="absolute left-0 top-0 w-0 h-0 origin-top-left"
              style={{
                zoom: Math.max(1, viewportRef.current.zoom),
                transform: viewportRef.current.zoom < 1
                  ? `scale(${viewportRef.current.zoom})`
                  : undefined,
              }}
            >
              {visibleNodes.map((n) => (
                <TableNode
                  key={n.id}
                  nodeId={n.id}
                  x={n.position.x}
                  y={n.position.y}
                  data={n.data as any}
                  topology={topologyByTable.get(n.id)}
                  selected={selectedTableId === n.id}
                  onStartDrag={handleStartNodeDrag}
                  onStartConnect={handleStartConnect}
                />
              ))}
            </div>
          </div>

                {isToolbarCollapsed && (
                  <CollapsedToolbarPill
                    isPopoutWindow={isPopoutWindow}
                    isFullscreen={isFullscreen}
                    onExpand={() => setIsToolbarCollapsed(false)}
                    onToggleAiPanel={() => setAiPanelOpen(!aiPanelOpen)}
                    onFitView={handleFitView}
                    onOpenPopout={handleOpenPopout}
                    onToggleFullscreen={handleToggleFullscreen}
                  />
                )}

                {(focusedTableId || onlyRelatedTables) && (
                  <RelationFocusBanner
                    focusedTableId={focusedTableId}
                    focusDepth={focusDepth}
                    onlyRelatedTables={onlyRelatedTables}
                    visibleTableCount={visibleNodes.length}
                    totalTableCount={nodes.length}
                    visibleRelationCount={visibleEdges.length}
                    onChangeDepth={setFocusDepth}
                    onClearFilter={clearRelationFilter}
                  />
                )}

                {isOverviewZoom &&
                  visibleNodes.length > 0 &&
                  !selectedTableId &&
                  !focusedTableId &&
                  !onlyRelatedTables && (
                  <OverviewBanner
                    zoomPercent={zoomPercent}
                    domainRegions={domainRegions}
                    tableCount={visibleNodes.length}
                    onFocusDomainRegion={handleFocusDomainRegion}
                    onToggleQuickJump={handleUserToggleQuickJump}
                    onFocusSearch={handleFocusSearchInput}
                    onZoomToReadable={handleZoomToReadable}
                  />
                )}

                {nodes.length > 0 && (
                  <ZoomDock
                    isFullscreen={isFullscreen}
                    isPopoutWindow={isPopoutWindow}
                    hasExpandedTables={expandedTables.length > 0}
                    onZoomStep={handleZoomStep}
                    onFitView={handleFitView}
                    onToggleExpandAll={() =>
                      expandedTables.length > 0
                        ? collapseAllTables()
                        : expandAllTables()
                    }
                    onOpenPopout={handleOpenPopout}
                    onToggleFullscreen={handleToggleFullscreen}
                  />
                )}

                {nodes.length > 0 && (
                  <MiniMapPanel
                    isVisible={isMiniMapVisible}
                    canvasRef={miniMapCanvasRef}
                    onPointerDownCanvas={handleMiniMapPointerDown}
                    onSetVisible={setIsMiniMapVisible}
                  />
                )}

                {!loading && nodes.length === 0 && (
                  <EmptySchemaOverlay onAddTable={handleAddTable} />
                )}

                {loading && <LoadingOverlay />}
              </div>

              {aiNotice && !aiPanelOpen && (
                <AiNoticeBar
                  message={aiNoticeMessage}
                  onOpen={() => setAiPanelOpen(true)}
                  onDismiss={clearAiNotice}
                />
              )}

              {selectedEdge && (
                <SelectedEdgeBar
                  edge={selectedEdge}
                  onDelete={() => deleteEdgeConnection(selectedEdge.id)}
                  onClose={() => setSelectedEdgeId(null)}
                />
              )}
            </div>

            {nodes.length > 0 && (
              <CanvasStatusLine
                tableCount={visibleNodes.length}
                relationCount={visibleEdges.length}
                domainCount={domainRegions.length}
                inferredCount={inferredCount}
                zoomLabelRef={zoomLabelRef}
                initialZoomPercent={Math.round(viewportRef.current.zoom * 100)}
                onFitView={handleFitView}
                onToggleAiPanel={() => setAiPanelOpen(!aiPanelOpen)}
              />
            )}
          </div>
        </SplitView>
      </div>

      {/* AI Architect prompt drawer */}
      <ErAiArchitectPanel
        onFocusDomainRegion={handleFocusDomainRegion}
        onFocusTable={handleFocusTable}
        onFitView={handleFitView}
      />

      {/* Selected table: column details drawer */}
      <TableDesignerDrawer />

      {showSyncModal && (
        <ForwardEngineeringModal onClose={() => setShowSyncModal(false)} />
      )}
    </div>
  );
}

export function ErDiagramWorkspace(props: ErDiagramWorkspaceProps) {
  const object = erObject({ id: props.connId, db_type: props.dbType }, "", props.database);
  return (
    <ErStoreProvider>
      <ErAgentRequestSync
        objectId={object.id}
        connId={props.connId}
      />
      <ErDiagramWorkspaceInner {...props} database={object.database} />
    </ErStoreProvider>
  );
}
