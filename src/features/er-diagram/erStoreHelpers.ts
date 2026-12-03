import {
  MarkerType,
  type Node,
  type Edge,
  type OnNodesChange,
  type OnEdgesChange,
} from "@xyflow/react";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, DbType } from "../../shared/types";
import type {
  ErDomainGroup,
  ErDomainRegion,
  ErEdgeStyle,
  ErLayoutMode,
  ErViewMode,
  VirtualEdgeSpec,
} from "./erLayout";
import type { ErRelationFocusDepth } from "./erRelationFocus";
export interface TableSchema {
  name: string;
  columns: ColumnInfo[];
  foreignKeys: ForeignKeyInfo[];
  indexes: IndexInfo[];
}

export interface DbSchema {
  tables: Record<string, TableSchema>;
}

export interface SavedLayout {
  nodes: { id: string; position: { x: number; y: number }; color?: string; domain?: string }[];
  virtualEdges?: VirtualEdgeSpec[];
  domains?: ErDomainGroup[];
  layoutMode?: ErLayoutMode;
  viewMode?: ErViewMode;
  edgeStyle?: ErEdgeStyle;
  userArranged?: boolean;
  aiThinkingSteps?: string[];
  aiProvider?: string | null;
  aiCustomPrompt?: string;
  aiPromptHistory?: string[];
}

export const DEFAULT_ER_TABLE_COLOR = "#3b82f6";

export const ER_TABLE_COLOR_PRESETS = [
  { key: "tdColorBlue" as const, value: "#3b82f6" },
  { key: "tdColorEmerald" as const, value: "#10b981" },
  { key: "tdColorPurple" as const, value: "#8b5cf6" },
  { key: "tdColorOrange" as const, value: "#f97316" },
  { key: "tdColorRed" as const, value: "#ef4444" },
  { key: "tdColorSlate" as const, value: "#64748b" },
];

export const DOMAIN_PALETTE = [
  "#3b82f6", // Blue
  "#8b5cf6", // Violet
  "#10b981", // Emerald
  "#f59e0b", // Amber
  "#06b6d4", // Cyan
  "#ec4899", // Pink
  "#f97316", // Orange
  "#6366f1", // Indigo
];

export function getDefaultTableColor(tableName: string, index: number): string {
  const prefix = tableName.includes("_")
    ? tableName.split("_")[0].toLowerCase()
    : tableName.toLowerCase().slice(0, 4);
  let hash = 0;
  for (let i = 0; i < prefix.length; i++) {
    hash = (hash * 31 + prefix.charCodeAt(i)) >>> 0;
  }
  return DOMAIN_PALETTE[(hash + index) % DOMAIN_PALETTE.length];
}

export function buildStyledEdge(params: {
  id: string;
  source: string;
  sourceCol: string;
  target: string;
  targetCol: string;
  isVirtual?: boolean;
  isInferred?: boolean;
  animated?: boolean;
  fkName?: string | null;
  onUpdate?: string | null;
  onDelete?: string | null;
}): Edge {
  const {
    id,
    source,
    sourceCol,
    target,
    targetCol,
    isVirtual = false,
    isInferred = false,
    animated = false,
    fkName,
    onUpdate,
    onDelete,
  } = params;

  const strokeColor = isInferred
    ? "#a855f7"
    : isVirtual
    ? "#f59e0b"
    : "#3b82f6";

  const className = isInferred
    ? "inferred-edge"
    : isVirtual
    ? "virtual-edge"
    : "sql-edge";

  return {
    id,
    source,
    sourceHandle: `${sourceCol}-right`,
    target,
    targetHandle: `${targetCol}-left`,
    type: "smoothstep",
    style: {
      stroke: strokeColor,
      strokeWidth: 2,
      ...(isVirtual || isInferred ? { strokeDasharray: "6,4" } : {}),
    },
    markerEnd: {
      type: MarkerType.ArrowClosed,
      width: 15,
      height: 15,
      color: strokeColor,
    },
    className,
    animated,
    data: {
      isVirtual,
      isInferred,
      sourceCol,
      targetCol,
      fkName,
      onUpdate,
      onDelete,
      label: `${source}.${sourceCol} → ${target}.${targetCol}`,
    },
  };
}

export interface ErState {
  nodes: Node[];
  edges: Edge[];
  initialSchema: DbSchema | null;
  currentSchema: DbSchema | null;
  loading: boolean;
  saving: boolean;
  savedRecently: boolean;
  error: string | null;
  selectedTableId: string | null;
  hoveredTableId: string | null;
  selectedEdgeId: string | null;
  connectionId: string | null;
  dbType: DbType | null;
  database: string | null;
  availableDatabases: string[];

  // Display & Layout Controls
  layoutMode: ErLayoutMode;
  viewMode: ErViewMode;
  edgeStyle: ErEdgeStyle;
  searchQuery: string;
  expandedTables: string[];
  showInferredEdges: boolean;
  lowDetailZoom: boolean;
  layoutVersion: number;
  domainGroups: ErDomainGroup[];
  domainRegions: ErDomainRegion[];
  aiArranging: boolean;
  aiNotice: { type: "ai" | "fallback"; domainCount: number } | null;
  aiThinkingSteps: string[];
  aiProvider: string | null;
  aiError: string | null;
  aiPanelOpen: boolean;
  aiCustomPrompt: string;
  aiPromptHistory: string[];
  isFullscreen: boolean;
  isToolbarCollapsed: boolean;
  isMiniMapVisible: boolean;
  focusedTableId: string | null;
  focusDepth: ErRelationFocusDepth;
  onlyRelatedTables: boolean;
  unfilteredPositions: Record<string, { x: number; y: number }> | null;

  // Actions
  loadSchema: (connId: string, dbType: DbType, database?: string) => Promise<void>;
  switchDatabase: (database: string) => Promise<void>;
  saveLayout: () => Promise<void>;
  onNodesChange: OnNodesChange;
  onEdgesChange: OnEdgesChange;
  updateNodePosition: (id: string, x: number, y: number) => void;
  updateNodeColor: (id: string, color: string) => void;
  setSelectedTableId: (id: string | null) => void;
  setHoveredTableId: (id: string | null) => void;
  setSelectedEdgeId: (id: string | null) => void;
  setLayoutMode: (mode: ErLayoutMode) => void;
  setViewMode: (mode: ErViewMode) => void;
  setEdgeStyle: (style: ErEdgeStyle) => void;
  setSearchQuery: (query: string) => void;
  toggleTableExpanded: (tableName: string) => void;
  expandAllTables: () => void;
  collapseAllTables: () => void;
  setShowInferredEdges: (show: boolean) => void;
  setLowDetailZoom: (low: boolean) => void;
  clearAiNotice: () => void;
  clearDomainGroups: () => void;
  setAiPanelOpen: (open: boolean) => void;
  setAiCustomPrompt: (prompt: string) => void;
  arrangeWithAi: (customPromptOverride?: string) => Promise<void>;
  setIsFullscreen: (val: boolean | ((prev: boolean) => boolean)) => void;
  setIsToolbarCollapsed: (val: boolean | ((prev: boolean) => boolean)) => void;
  setIsMiniMapVisible: (val: boolean | ((prev: boolean) => boolean)) => void;
  setFocusedTable: (tableId: string | null, depth?: ErRelationFocusDepth) => void;
  toggleFocusedTable: (tableId: string) => void;
  setFocusDepth: (depth: ErRelationFocusDepth) => void;
  setOnlyRelatedTables: (onlyRelated: boolean) => void;
  clearRelationFilter: () => void;

  // Modeling Actions (Modify visual state)
  addTable: (name: string) => void;
  deleteTable: (name: string) => void;
  updateTable: (oldName: string, updated: TableSchema, colRenameMap?: Map<string, string>) => void;
  addEdgeConnection: (sourceTable: string, sourceCol: string, targetTable: string, targetCol: string) => void;
  deleteEdgeConnection: (edgeId: string) => void;
  resetLayout: (modeOverride?: ErLayoutMode) => void;
}

