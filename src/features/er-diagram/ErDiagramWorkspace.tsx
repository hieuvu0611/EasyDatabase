import {
  useEffect,
  useCallback,
  useMemo,
  useState,
  useRef,
} from "react";

import { useErStore, ErStoreProvider } from "./erStore";
import { TableNode } from "./TableNode";
import {
  drawErCanvasAndMinimap,
  type ConnectDraft,
  type ViewportTransform,
} from "./erCanvasRenderer";
import { useErSceneTopology } from "./erSceneTopology";
import { useErViewportControls } from "./useErViewportControls";
import { useErCanvasInteractions } from "./useErCanvasInteractions";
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
  SelectedEdgeBar,
  ZoomDock,
} from "./ErCanvasOverlays";
import { useTranslation } from "../../hooks/useTranslation";

interface ErDiagramWorkspaceProps {
  connId: string;
  dbType: "postgres" | "mysql" | "mongodb" | "redis";
  database?: string;
  isPopoutWindow?: boolean;
}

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

  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const miniMapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const nodesLayerRef = useRef<HTMLDivElement | null>(null);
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
  const connectDraftRef = useRef<ConnectDraft | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const isViewportInteractingRef = useRef<boolean>(false);
  const viewportSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const applyNodesLayerTransform = useCallback(
    (vp: ViewportTransform, interacting: boolean) => {
      const el = nodesLayerRef.current;
      if (!el) return;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const tx = interacting ? vp.x : Math.round(vp.x * dpr) / dpr;
      const ty = interacting ? vp.y : Math.round(vp.y * dpr) / dpr;
      const z = Math.round(vp.zoom * 10000) / 10000;
      el.style.willChange = interacting ? "transform" : "auto";
      el.style.transform = `translate(${tx}px, ${ty}px) scale(${z})`;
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


  const {
    expandedSet,
    topologyByTable,
    nodeMetaMap,
    computeEdgeGeometries,
    staticEdgeGeometries,
    batchedEdgePaths,
    staticWorldBounds,
  } = useErSceneTopology({
    nodes,
    edges,
    expandedTables,
    viewMode,
    edgeStyle,
    domainRegions,
    livePosOverrideRef,
  });

  const renderCanvasNow = useCallback(() => {
    const canvas = sceneCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    drawErCanvasAndMinimap({
      canvas,
      container,
      mini: miniMapCanvasRef.current,
      vp: viewportRef.current,
      activeHoveredId: hoveredTableIdRef.current,
      livePosOverrides: livePosOverrideRef.current,
      connectDraft: connectDraftRef.current,
      nodes,
      nodesCount: nodesRef.current.length,
      domainRegions,
      nodeMetaMap,
      selectedEdgeId,
      edgeStyle,
      staticEdgeGeometries,
      batchedEdgePaths,
      staticWorldBounds,
      computeEdgeGeometries,
      isMiniMapVisible,
      zoomLabelEl: zoomLabelRef.current,
      syncZoomState,
    });
  }, [
    nodes,
    domainRegions,
    nodeMetaMap,
    selectedEdgeId,
    edgeStyle,
    staticEdgeGeometries,
    batchedEdgePaths,
    staticWorldBounds,
    computeEdgeGeometries,
    isMiniMapVisible,
    syncZoomState,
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


  const {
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
  } = useErViewportControls({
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
  });

  const {
    handleMiniMapPointerDown,
    handleStartNodeDrag,
    handleStartConnect,
    handleCanvasPointerDown,
  } = useErCanvasInteractions({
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
    nodesLength: nodes.length,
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
  });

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

          {/* Direct-DOM Transform Layer for All Interactive Table Cards */}
          <div
            ref={nodesLayerRef}
            className="absolute inset-0 origin-top-left pointer-events-none z-[2]"
            style={{
              transform: `translate(${Math.round(viewportRef.current.x)}px, ${Math.round(viewportRef.current.y)}px) scale(${viewportRef.current.zoom})`,
            }}
          >
            {nodes.map((n) => (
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

                {isOverviewZoom && nodes.length > 0 && !selectedTableId && (
                  <OverviewBanner
                    zoomPercent={zoomPercent}
                    domainRegions={domainRegions}
                    tableCount={nodes.length}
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
                tableCount={nodes.length}
                relationCount={edges.length}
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
  return (
    <ErStoreProvider>
      <ErDiagramWorkspaceInner {...props} />
    </ErStoreProvider>
  );
}
