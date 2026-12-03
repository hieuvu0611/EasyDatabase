import { create, createStore, useStore, type StateCreator, type StoreApi } from "zustand";
import { createContext, useContext, useRef, type ReactNode, createElement } from "react";
import { applyNodeChanges, applyEdgeChanges } from "@xyflow/react";
import {
  computeCleanLayout,
  computeDomainClusterLayout,
  computeDomainRegionsFromNodes,
  normalizeErEdgeStyle,
  normalizeErLayoutMode,
  normalizeErViewMode,
  resolveOptimalEdgeHandles,
  type VirtualEdgeSpec,
} from "./erLayout";
import {
  computeFocusedSubgraphLayout,
  getRelatedTableNames,
  type ErRelationFocusDepth,
} from "./erRelationFocus";
import type {
  DbSchema,
  ErState,
  TableSchema,
} from "./erStoreHelpers";
import { createErLoadSaveActions } from "./erStoreLoadSave";
import { createErMutationActions } from "./erStoreMutations";

export type { TableSchema, DbSchema, ErState };

export const erStoreCreator: StateCreator<ErState> = (set, get) => {
  const savedRecentlyTimer = { current: null as ReturnType<typeof setTimeout> | null };

  const applyRelationFilter = (next: {
    focusedTableId: string | null;
    focusDepth: ErRelationFocusDepth;
    onlyRelatedTables: boolean;
  }) => {
    const state = get();
    const { currentSchema } = state;
    if (!currentSchema) {
      set({
        focusedTableId: next.focusedTableId,
        focusDepth: next.focusDepth,
        onlyRelatedTables: next.onlyRelatedTables,
      });
      return;
    }

    const wasFiltered = Boolean(state.focusedTableId || state.onlyRelatedTables);
    const isNowFiltered = Boolean(next.focusedTableId || next.onlyRelatedTables);

    const snapshot: Record<string, { x: number; y: number }> | null = isNowFiltered
      ? wasFiltered && state.unfilteredPositions
        ? state.unfilteredPositions
        : Object.fromEntries(
            state.nodes.map((n) => [n.id, { x: n.position.x, y: n.position.y }])
          )
      : null;

    const layoutMode = normalizeErLayoutMode(state.layoutMode);
    const viewMode = normalizeErViewMode(state.viewMode);
    const edgeStyle = normalizeErEdgeStyle(state.edgeStyle);
    const expandedSet = new Set(state.expandedTables);

    if (!isNowFiltered) {
      const restoredPositions = state.unfilteredPositions || {};
      const nextNodes = state.nodes.map((n) => ({
        ...n,
        position: restoredPositions[n.id] || n.position,
      }));
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        state.edges,
        viewMode,
        expandedSet,
        edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              nextNodes,
              state.domainGroups,
              viewMode,
              expandedSet
            )
          : [];
      set({
        focusedTableId: null,
        focusDepth: next.focusDepth,
        onlyRelatedTables: false,
        unfilteredPositions: null,
        nodes: nextNodes,
        edges: nextEdges,
        domainRegions: nextRegions,
        layoutVersion: state.layoutVersion + 1,
      });
      return;
    }

    const allTableNames = Object.keys(currentSchema.tables);
    const visibleSet = getRelatedTableNames(allTableNames, state.edges, {
      focusedTableId: next.focusedTableId,
      focusDepth: next.focusDepth,
      onlyRelatedTables: next.onlyRelatedTables,
    });

    const subgraphPositions = computeFocusedSubgraphLayout({
      tablesByName: currentSchema.tables,
      visibleTableNames: visibleSet,
      edges: state.edges,
      layoutMode,
      viewMode,
      expandedTables: expandedSet,
      showInferredEdges: state.showInferredEdges,
      focusedTableId: next.focusedTableId,
    });

    const nextNodes = state.nodes.map((n) =>
      visibleSet.has(n.id) && subgraphPositions[n.id]
        ? { ...n, position: subgraphPositions[n.id] }
        : n
    );
    const nextEdges = resolveOptimalEdgeHandles(
      nextNodes,
      state.edges,
      viewMode,
      expandedSet,
      edgeStyle
    );
    const nextRegions =
      !next.focusedTableId && state.domainGroups.length > 0
        ? computeDomainRegionsFromNodes(
            nextNodes.filter((n) => visibleSet.has(n.id)),
            state.domainGroups,
            viewMode,
            expandedSet
          )
        : [];

    set({
      focusedTableId: next.focusedTableId,
      focusDepth: next.focusDepth,
      onlyRelatedTables: next.onlyRelatedTables,
      unfilteredPositions: snapshot,
      nodes: nextNodes,
      edges: nextEdges,
      domainRegions: nextRegions,
      layoutVersion: state.layoutVersion + 1,
    });
  };

  return {
  nodes: [],
  edges: [],
  initialSchema: null,
  currentSchema: null,
  loading: false,
  saving: false,
  savedRecently: false,
  error: null,
  selectedTableId: null,
  hoveredTableId: null,
  selectedEdgeId: null,
  connectionId: null,
  dbType: null,
  database: null,
  availableDatabases: [],

  layoutMode: "hierarchical",
  viewMode: "all",
  edgeStyle: "smoothstep",
  searchQuery: "",
  expandedTables: [],
  showInferredEdges: true,
  lowDetailZoom: false,
  layoutVersion: 0,
  domainGroups: [],
  domainRegions: [],
  aiArranging: false,
  aiNotice: null,
  aiThinkingSteps: [],
  aiProvider: null,
  aiError: null,
  aiPanelOpen: false,
  aiCustomPrompt: "",
  aiPromptHistory: [],
  isFullscreen: false,
  isToolbarCollapsed: false,
  isMiniMapVisible: true,
  focusedTableId: null,
  focusDepth: 1,
  onlyRelatedTables: false,
  unfilteredPositions: null,

  ...createErLoadSaveActions(set, get, savedRecentlyTimer),

  onNodesChange: (changes) => {
    set((state) => ({
      nodes: applyNodeChanges(changes, state.nodes),
    }));
  },

  onEdgesChange: (changes) => {
    set((state) => ({
      edges: applyEdgeChanges(changes, state.edges),
    }));
  },

  updateNodePosition: (id, x, y) => {
    set((state) => {
      const nextNodes = state.nodes.map((n) =>
        n.id === id ? { ...n, position: { x, y } } : n
      );
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        state.edges,
        state.viewMode,
        new Set(state.expandedTables),
        state.edgeStyle,
        id
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              nextNodes,
              state.domainGroups,
              state.viewMode,
              new Set(state.expandedTables)
            )
          : state.domainRegions;
      return {
        nodes: nextNodes,
        edges: nextEdges,
        domainRegions: nextRegions,
      };
    });
    get().saveLayout();
  },

  updateNodeColor: (id, color) => {
    set((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === id
          ? {
              ...n,
              data: {
                ...n.data,
                color,
              },
            }
          : n
      ),
    }));
    get().saveLayout();
  },

  setSelectedTableId: (selectedTableId) =>
    set((state) => {
      if (selectedTableId && state.aiArranging) return state;
      return {
        selectedTableId,
        ...(selectedTableId ? { aiPanelOpen: false } : {}),
      };
    }),
  setHoveredTableId: (hoveredTableId) => set({ hoveredTableId }),
  setSelectedEdgeId: (selectedEdgeId) => set({ selectedEdgeId }),

  setLayoutMode: (rawLayoutMode) => {
    const layoutMode = normalizeErLayoutMode(rawLayoutMode, get().layoutMode);
    set({ layoutMode });
    get().resetLayout(layoutMode);
  },

  setViewMode: (rawViewMode) => {
    const viewMode = normalizeErViewMode(rawViewMode, get().viewMode);
    const {
      currentSchema,
      layoutMode: rawLayoutMode,
      expandedTables,
      edges,
      edgeStyle: rawEdgeStyle,
      domainGroups,
    } = get();
    const layoutMode = normalizeErLayoutMode(rawLayoutMode);
    const edgeStyle = normalizeErEdgeStyle(rawEdgeStyle);
    if (!currentSchema) {
      set({ viewMode });
      return;
    }

    if (get().focusedTableId || get().onlyRelatedTables) {
      set({ viewMode });
      applyRelationFilter({
        focusedTableId: get().focusedTableId,
        focusDepth: get().focusDepth,
        onlyRelatedTables: get().onlyRelatedTables,
      });
      get().saveLayout();
      return;
    }

    const tables = Object.values(currentSchema.tables);
    const virtualEdges: VirtualEdgeSpec[] = edges
      .filter((e) => e.data?.isVirtual)
      .map((e) => ({
        id: e.id,
        source: e.source,
        sourceHandle: e.sourceHandle || "",
        target: e.target,
        targetHandle: e.targetHandle || "",
      }));

    const clustered =
      domainGroups.length > 0
        ? computeDomainClusterLayout(tables, domainGroups, {
            mode: layoutMode,
            viewMode,
            expandedTables: new Set(expandedTables),
            virtualEdges,
          })
        : null;

    const newPositions = clustered
      ? clustered.positions
      : computeCleanLayout(tables, {
          mode: layoutMode,
          viewMode,
          expandedTables: new Set(expandedTables),
          virtualEdges,
        });

    set((state) => {
      const nextNodes = state.nodes.map((n) => ({
        ...n,
        position: newPositions[n.id] || n.position,
      }));
      const nextEdges = resolveOptimalEdgeHandles(
        nextNodes,
        state.edges,
        viewMode,
        new Set(state.expandedTables),
        edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              nextNodes,
              state.domainGroups,
              viewMode,
              new Set(state.expandedTables)
            )
          : [];
      return {
        viewMode,
        nodes: nextNodes,
        edges: nextEdges,
        domainRegions: nextRegions,
        layoutVersion: state.layoutVersion + 1,
      };
    });
    get().saveLayout();
  },

  setEdgeStyle: (rawEdgeStyle) => {
    const edgeStyle = normalizeErEdgeStyle(rawEdgeStyle, get().edgeStyle);
    set((state) => ({
      edgeStyle,
      edges: resolveOptimalEdgeHandles(
        state.nodes,
        state.edges,
        state.viewMode,
        new Set(state.expandedTables),
        edgeStyle
      ),
    }));
    get().saveLayout();
  },

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  toggleTableExpanded: (tableName) => {
    set((state) => {
      const nextSet = new Set(state.expandedTables);
      if (nextSet.has(tableName)) {
        nextSet.delete(tableName);
      } else {
        nextSet.add(tableName);
      }
      const nextExpanded = [...nextSet];
      const nextEdges = resolveOptimalEdgeHandles(
        state.nodes,
        state.edges,
        state.viewMode,
        nextSet,
        state.edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              state.nodes,
              state.domainGroups,
              state.viewMode,
              nextSet
            )
          : state.domainRegions;
      return {
        expandedTables: nextExpanded,
        edges: nextEdges,
        domainRegions: nextRegions,
      };
    });
  },

  expandAllTables: () => {
    const { currentSchema } = get();
    if (!currentSchema) return;
    const allNames = Object.keys(currentSchema.tables);
    const nextSet = new Set(allNames);
    set((state) => {
      const nextEdges = resolveOptimalEdgeHandles(
        state.nodes,
        state.edges,
        state.viewMode,
        nextSet,
        state.edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              state.nodes,
              state.domainGroups,
              state.viewMode,
              nextSet
            )
          : state.domainRegions;
      return {
        expandedTables: allNames,
        edges: nextEdges,
        domainRegions: nextRegions,
        layoutVersion: state.layoutVersion + 1,
      };
    });
  },

  collapseAllTables: () => {
    const emptySet = new Set<string>();
    set((state) => {
      const nextEdges = resolveOptimalEdgeHandles(
        state.nodes,
        state.edges,
        state.viewMode,
        emptySet,
        state.edgeStyle
      );
      const nextRegions =
        state.domainGroups.length > 0
          ? computeDomainRegionsFromNodes(
              state.nodes,
              state.domainGroups,
              state.viewMode,
              emptySet
            )
          : state.domainRegions;
      return {
        expandedTables: [],
        edges: nextEdges,
        domainRegions: nextRegions,
        layoutVersion: state.layoutVersion + 1,
      };
    });
  },

  setShowInferredEdges: (showInferredEdges) => {
    set({ showInferredEdges });
  },

  setLowDetailZoom: (lowDetailZoom) => {
    if (get().lowDetailZoom !== lowDetailZoom) {
      set({ lowDetailZoom });
    }
  },

  clearAiNotice: () => {
    set({ aiNotice: null });
  },

  clearDomainGroups: () => {
    set({
      domainGroups: [],
      domainRegions: [],
      aiNotice: null,
    });
    get().resetLayout();
  },

  setAiPanelOpen: (aiPanelOpen) => {
    set(() => ({
      aiPanelOpen,
      ...(aiPanelOpen ? { selectedTableId: null } : {}),
    }));
  },

  setAiCustomPrompt: (aiCustomPrompt) => {
    set({ aiCustomPrompt });
  },

  setIsFullscreen: (val) => {
    set((state) => ({
      isFullscreen: typeof val === "function" ? val(state.isFullscreen) : val,
    }));
  },

  setIsToolbarCollapsed: (val) => {
    set((state) => ({
      isToolbarCollapsed:
        typeof val === "function" ? val(state.isToolbarCollapsed) : val,
    }));
  },

  setIsMiniMapVisible: (val) => {
    set((state) => ({
      isMiniMapVisible:
        typeof val === "function" ? val(state.isMiniMapVisible) : val,
    }));
  },

  setFocusedTable: (tableId, depth) => {
    const state = get();
    const nextDepth = depth ?? state.focusDepth;
    applyRelationFilter({
      focusedTableId: tableId,
      focusDepth: nextDepth,
      onlyRelatedTables: state.onlyRelatedTables,
    });
  },

  toggleFocusedTable: (tableId) => {
    const state = get();
    const nextTableId = state.focusedTableId === tableId ? null : tableId;
    applyRelationFilter({
      focusedTableId: nextTableId,
      focusDepth: state.focusDepth,
      onlyRelatedTables: state.onlyRelatedTables,
    });
  },

  setFocusDepth: (depth) => {
    const state = get();
    applyRelationFilter({
      focusedTableId: state.focusedTableId,
      focusDepth: depth,
      onlyRelatedTables: state.onlyRelatedTables,
    });
  },

  setOnlyRelatedTables: (onlyRelated) => {
    const state = get();
    applyRelationFilter({
      focusedTableId: state.focusedTableId,
      focusDepth: state.focusDepth,
      onlyRelatedTables: onlyRelated,
    });
  },

  clearRelationFilter: () => {
    const state = get();
    applyRelationFilter({
      focusedTableId: null,
      focusDepth: state.focusDepth,
      onlyRelatedTables: false,
    });
  },

  ...createErMutationActions(set, get),
  };
};

export const useErStoreGlobal = create<ErState>(erStoreCreator);
export const createErStore = () => createStore<ErState>(erStoreCreator);
export const ErStoreContext = createContext<ReturnType<typeof createErStore> | null>(null);

export function ErStoreProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<ReturnType<typeof createErStore>>(null);
  if (!storeRef.current) {
    storeRef.current = createErStore();
  }
  return createElement(ErStoreContext.Provider, { value: storeRef.current }, children);
}

export function useErStore<T = ErState>(selector?: (state: ErState) => T): T {
  const scopedStore = useContext(ErStoreContext);
  // The global zustand hook also exposes the store API, so a single unconditional
  // useStore call serves both the scoped (provider) and global (fallback) cases.
  const store = scopedStore ?? (useErStoreGlobal as unknown as StoreApi<ErState>);
  return useStore(store, selector ? selector : ((s) => s as any));
}
