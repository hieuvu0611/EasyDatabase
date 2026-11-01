import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import type { Node } from "@xyflow/react";
import type { TableSchema } from "./erStore";
import { openErPopoutWindow, setNativeWindowFullscreen } from "./erApi";
import { NODE_MIN_WIDTH, type ErDomainRegion } from "./erLayout";
import type { ViewportTransform } from "./erCanvasRenderer";
import type { NodeMeta } from "./erSceneTopology";

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 2.2;
const OVERVIEW_READABILITY_ZOOM_THRESHOLD = 0.35;

export function useErViewportControls({
  connId,
  dbType,
  database,
  activeDatabase,
  nodes,
  domainRegions,
  nodeMetaMap,
  selectedTableId,
  aiPanelOpen,
  aiArranging,
  layoutVersion,
  isFullscreen,
  isToolbarCollapsed,
  searchQuery,
  searchMatchIndex,
  setSearchMatchIndex,
  setQuickJumpOpen,
  setHoveredTableId,
  setIsToolbarCollapsed,
  setIsFullscreen,
  containerRef,
  searchInputRef,
  viewportRef,
  lastFittedVersionRef,
  userToggledNavigatorRef,
  hoveredTableIdRef,
  isViewportInteractingRef,
  syncZoomState,
  markViewportInteracting,
  scheduleRender,
}: {
  connId: string;
  dbType: "postgres" | "mysql" | "mongodb" | "redis";
  database?: string;
  activeDatabase: string | null;
  nodes: Node[];
  domainRegions: ErDomainRegion[];
  nodeMetaMap: Map<string, NodeMeta>;
  selectedTableId: string | null;
  aiPanelOpen: boolean;
  aiArranging: boolean;
  layoutVersion: number;
  isFullscreen: boolean;
  isToolbarCollapsed: boolean;
  searchQuery: string;
  searchMatchIndex: number;
  setSearchMatchIndex: (idx: number) => void;
  setQuickJumpOpen: (open: boolean) => void;
  setHoveredTableId: (id: string | null) => void;
  setIsToolbarCollapsed: (collapsed: boolean) => void;
  setIsFullscreen: (val: boolean | ((prev: boolean) => boolean)) => void;
  containerRef: MutableRefObject<HTMLDivElement | null>;
  searchInputRef: MutableRefObject<HTMLInputElement | null>;
  viewportRef: MutableRefObject<ViewportTransform>;
  lastFittedVersionRef: MutableRefObject<number>;
  userToggledNavigatorRef: MutableRefObject<boolean>;
  hoveredTableIdRef: MutableRefObject<string | null>;
  isViewportInteractingRef: MutableRefObject<boolean>;
  syncZoomState: (zoom: number, nodesCount: number) => void;
  markViewportInteracting: () => void;
  scheduleRender: () => void;
}) {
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
  }, [selectedTableId, aiPanelOpen, aiArranging, containerRef]);

  // Fit entire diagram into unobstructed viewport
  const handleFitView = useCallback(() => {
    const container = containerRef.current;
    if (!container || nodes.length === 0) return;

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

    for (const n of nodes) {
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
    syncZoomState(zoom, nodes.length);
    if (
      zoom < OVERVIEW_READABILITY_ZOOM_THRESHOLD &&
      nodes.length >= 16 &&
      !userToggledNavigatorRef.current
    ) {
      setQuickJumpOpen(true);
    }
    scheduleRender();
  }, [
    nodes,
    domainRegions,
    nodeMetaMap,
    getUnobstructedViewportBox,
    syncZoomState,
    scheduleRender,
    containerRef,
    setQuickJumpOpen,
    userToggledNavigatorRef,
    viewportRef,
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
  }, [layoutVersion, nodes.length, handleFitView, lastFittedVersionRef]);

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
    [
      getUnobstructedViewportBox,
      nodes.length,
      syncZoomState,
      scheduleRender,
      containerRef,
      viewportRef,
    ]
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
      hoveredTableIdRef,
      viewportRef,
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
  }, [searchQuery, setSearchMatchIndex]);

  const handleJumpToSearchMatch = useCallback(
    (direction: 1 | -1 = 1) => {
      if (matchingNodeIds.length === 0) return;
      const nextIdx =
        (searchMatchIndex + direction + matchingNodeIds.length) %
        matchingNodeIds.length;
      setSearchMatchIndex(nextIdx);
      handleFocusTable(matchingNodeIds[nextIdx]);
    },
    [matchingNodeIds, searchMatchIndex, handleFocusTable, setSearchMatchIndex]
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
  }, [scheduleRender, containerRef]);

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
  }, [markViewportInteracting, scheduleRender, containerRef, viewportRef]);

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
    [
      getUnobstructedViewportBox,
      nodes.length,
      syncZoomState,
      scheduleRender,
      isViewportInteractingRef,
      viewportRef,
    ]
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
  }, [
    getUnobstructedViewportBox,
    nodes.length,
    syncZoomState,
    scheduleRender,
    isViewportInteractingRef,
    viewportRef,
  ]);

  const handleFocusSearchInput = useCallback(() => {
    if (isToolbarCollapsed) {
      setIsToolbarCollapsed(false);
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 20);
    } else {
      searchInputRef.current?.focus();
    }
  }, [isToolbarCollapsed, setIsToolbarCollapsed, searchInputRef]);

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


  return {
    handleFitView,
    handleFocusDomainRegion,
    handleFocusTable,
    matchingNodeIds,
    handleJumpToSearchMatch,
    handleZoomStep,
    handleZoomToReadable,
    handleFocusSearchInput,
    handleToggleFullscreen,
    handleOpenPopout,
  };
}
