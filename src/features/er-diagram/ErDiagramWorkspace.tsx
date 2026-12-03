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

  const [canvasWidth, setCanvasWidth] = useState(1200);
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
  const visibleTableSet = useMemo(() => {
    if (!focusedTableId && !onlyRelatedTables) return null;
    return getRelatedTableNames(
      nodes.map((n) => n.id),
      edges,
      { focusedTableId, focusDepth, onlyRelatedTables }
    );
  }, [nodes, edges, focusedTableId, focusDepth, onlyRelatedTables]);

  const visibleNodes = useMemo(
    () => (visibleTableSet ? nodes.filter((n) => visibleTableSet.has(n.id)) : nodes),
    [nodes, visibleTableSet]
  );

  const visibleEdges = useMemo(
    () =>
      visibleTableSet
        ? edges.filter((e) => visibleTableSet.has(e.source) && visibleTableSet.has(e.target))
        : edges,
    [edges, visibleTableSet]
  );

  const nodesRef = useRef(visibleNodes);
  nodesRef.current = visibleNodes;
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

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      if (el.clientWidth > 0) setCanvasWidth(el.clientWidth);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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
    nodes: visibleNodes,
    edges: visibleEdges,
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
      nodes: visibleNodes,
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
    nodes: visibleNodes,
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
    nodesLength: visibleNodes.length,
    isRelationFiltered: Boolean(focusedTableId || onlyRelatedTables),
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
      data-fullscreen={isFullscreen ? "true" : undefined}
      className={
        isFullscreen
          ? "ed-fullscreen w-screen h-screen flex flex-col overflow-hidden select-none"
          : "flex-1 flex flex-col overflow-hidden relative select-none"
      }
      style={{
        background: "var(--canvas)",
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

      <div className="ed-drawer-host flex-1 min-h-0 flex">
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
            className="absolute inset-0 w-full h-full pointer-events-none z-0"
          />

          {/* Direct-DOM Transform Layer for All Interactive Table Cards */}
          <div
            ref={nodesLayerRef}
            className="absolute w-0 h-0 pointer-events-none z-0"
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

                {!loading && nodes.length === 0 && (
                  <EmptySchemaOverlay onAddTable={handleAddTable} />
                )}

                {loading && <LoadingOverlay />}
              </div>

              <div
                className="pointer-events-none absolute inset-x-3 top-3 flex flex-col items-center gap-2"
                style={{ zIndex: "var(--z-canvas-overlay)" }}
              >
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

                {aiNotice && !aiPanelOpen && !selectedTableId && (
                  <AiNoticeBar
                    message={aiNoticeMessage}
                    onOpen={() => setAiPanelOpen(true)}
                    onDismiss={clearAiNotice}
                  />
                )}
              </div>

              <div
                className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-col gap-2"
                style={{ zIndex: "var(--z-canvas-overlay)" }}
              >
                {selectedEdge && (
                  <div className="self-center max-w-full">
                    <SelectedEdgeBar
                      edge={selectedEdge}
                      onDelete={() => deleteEdgeConnection(selectedEdge.id)}
                      onClose={() => setSelectedEdgeId(null)}
                    />
                  </div>
                )}

                {nodes.length > 0 && (
                  <div className="flex items-end justify-between gap-2 w-full">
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
                    <MiniMapPanel
                      isVisible={
                        isMiniMapVisible &&
                        canvasWidth >= 560 &&
                        !selectedTableId &&
                        !aiPanelOpen &&
                        !aiArranging
                      }
                      canvasRef={miniMapCanvasRef}
                      onPointerDownCanvas={handleMiniMapPointerDown}
                      onSetVisible={setIsMiniMapVisible}
                    />
                  </div>
                )}
              </div>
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

        {/* AI Architect prompt drawer */}
        <ErAiArchitectPanel
          onFocusDomainRegion={handleFocusDomainRegion}
          onFocusTable={handleFocusTable}
          onFitView={handleFitView}
        />

        {/* Selected table: column details drawer */}
        <TableDesignerDrawer />
      </div>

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
