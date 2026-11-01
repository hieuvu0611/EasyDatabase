import { useCallback, useEffect, type MutableRefObject } from "react";
import type { Node } from "@xyflow/react";
import { setNativeWindowFullscreen } from "./erApi";
import { getColumnAnchorOffsetY, NODE_MIN_WIDTH, type ErEdgeStyle, type ErViewMode } from "./erLayout";
import { hitTestEdgeGeometry, type ComputedEdgeGeometry } from "./erCanvasGeometry";
import type { ConnectDraft, ViewportTransform } from "./erCanvasRenderer";
import type { NodeMeta } from "./erSceneTopology";

export function useErCanvasInteractions({
  containerRef,
  miniMapCanvasRef,
  nodesLayerRef,
  viewportRef,
  nodesRef,
  hoveredTableIdRef,
  livePosOverrideRef,
  connectDraftRef,
  isViewportInteractingRef,
  userToggledNavigatorRef,
  nodesLength,
  isRelationFiltered,
  clearRelationFilter,
  staticWorldBounds,
  nodeMetaMap,
  viewMode,
  expandedSet,
  staticEdgeGeometries,
  edgeStyle,
  addTableOpen,
  setAddTableOpen,
  showSyncModal,
  setShowSyncModal,
  selectedTableId,
  setSelectedTableId,
  aiPanelOpen,
  setAiPanelOpen,
  quickJumpOpen,
  setQuickJumpOpen,
  selectedEdgeId,
  setSelectedEdgeId,
  isFullscreen,
  setIsFullscreen,
  deleteEdgeConnection,
  updateNodePosition,
  setHoveredTableId,
  addEdgeConnection,
  handleFitView,
  handleZoomStep,
  handleToggleFullscreen,
  settleViewportNow,
  scheduleRender,
}: {
  containerRef: MutableRefObject<HTMLDivElement | null>;
  miniMapCanvasRef: MutableRefObject<HTMLCanvasElement | null>;
  nodesLayerRef: MutableRefObject<HTMLDivElement | null>;
  viewportRef: MutableRefObject<ViewportTransform>;
  nodesRef: MutableRefObject<Node[]>;
  hoveredTableIdRef: MutableRefObject<string | null>;
  livePosOverrideRef: MutableRefObject<Map<string, { x: number; y: number }>>;
  connectDraftRef: MutableRefObject<ConnectDraft | null>;
  isViewportInteractingRef: MutableRefObject<boolean>;
  userToggledNavigatorRef: MutableRefObject<boolean>;
  nodesLength: number;
  isRelationFiltered: boolean;
  clearRelationFilter: () => void;
  staticWorldBounds: { minX: number; minY: number; maxX: number; maxY: number };
  nodeMetaMap: Map<string, NodeMeta>;
  viewMode: ErViewMode;
  expandedSet: Set<string>;
  staticEdgeGeometries: ComputedEdgeGeometry[];
  edgeStyle: ErEdgeStyle;
  addTableOpen: boolean;
  setAddTableOpen: (v: boolean) => void;
  showSyncModal: boolean;
  setShowSyncModal: (v: boolean) => void;
  selectedTableId: string | null;
  setSelectedTableId: (v: string | null) => void;
  aiPanelOpen: boolean;
  setAiPanelOpen: (v: boolean) => void;
  quickJumpOpen: boolean;
  setQuickJumpOpen: (v: boolean) => void;
  selectedEdgeId: string | null;
  setSelectedEdgeId: (v: string | null) => void;
  isFullscreen: boolean;
  setIsFullscreen: (v: boolean | ((prev: boolean) => boolean)) => void;
  deleteEdgeConnection: (id: string) => void;
  updateNodePosition: (id: string, x: number, y: number) => void;
  setHoveredTableId: (id: string | null) => void;
  addEdgeConnection: (srcT: string, srcC: string, tgtT: string, tgtC: string) => void;
  handleFitView: () => void;
  handleZoomStep: (factor: number) => void;
  handleToggleFullscreen: () => void;
  settleViewportNow: () => void;
  scheduleRender: () => void;
}) {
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
        if (isRelationFiltered) {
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
    setAddTableOpen,
    showSyncModal,
    setShowSyncModal,
    selectedTableId,
    aiPanelOpen,
    quickJumpOpen,
    setQuickJumpOpen,
    userToggledNavigatorRef,
    selectedEdgeId,
    isRelationFiltered,
    clearRelationFilter,
    isFullscreen,
    setSelectedTableId,
    setAiPanelOpen,
    setSelectedEdgeId,
    setIsFullscreen,
    deleteEdgeConnection,
    handleFitView,
    handleZoomStep,
    handleToggleFullscreen,
  ]);

  // Interactive MiniMap Click & Drag Navigation
  const handleMiniMapPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      e.stopPropagation();
      const mini = miniMapCanvasRef.current;
      const container = containerRef.current;
      if (!mini || !container || nodesLength === 0) return;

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
    [
      nodesLength,
      staticWorldBounds,
      scheduleRender,
      containerRef,
      miniMapCanvasRef,
      viewportRef,
    ]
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
    [
      updateNodePosition,
      setHoveredTableId,
      scheduleRender,
      hoveredTableIdRef,
      livePosOverrideRef,
      nodesLayerRef,
      nodesRef,
      viewportRef,
    ]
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
    [
      nodeMetaMap,
      viewMode,
      expandedSet,
      addEdgeConnection,
      scheduleRender,
      connectDraftRef,
      containerRef,
      nodesRef,
      viewportRef,
    ]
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
      containerRef,
      hoveredTableIdRef,
      isViewportInteractingRef,
      viewportRef,
    ]
  );

  return {
    handleMiniMapPointerDown,
    handleStartNodeDrag,
    handleStartConnect,
    handleCanvasPointerDown,
  };
}
