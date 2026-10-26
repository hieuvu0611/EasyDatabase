import type { ErLayoutMode, ErViewMode } from "./erLayout";
import type { ErRelationFocusDepth } from "./erRelationFocus";

export interface ErDiagramRequest {
  operationId: string;
  connId: string;
  database?: string;
  table?: string;
  focusDepth: ErRelationFocusDepth;
  onlyRelated: boolean;
  viewMode?: ErViewMode;
  layout?: ErLayoutMode;
}

export interface ErDiagramReceipt {
  status: "applied" | "error";
  tables: string[];
  relationCount: number;
  error?: string;
}

export function parseErDiagramOptions(args: Record<string, unknown>): Omit<ErDiagramRequest, "operationId" | "connId" | "database"> {
  if (args.table !== undefined && (typeof args.table !== "string" || !args.table.trim())) {
    throw new Error("Argument `table` must be a non-empty table name.");
  }
  const table = typeof args.table === "string" ? args.table.trim() : undefined;
  if (args.focus_depth !== undefined && args.focus_depth !== "direct" && args.focus_depth !== "all") {
    throw new Error("Argument `focus_depth` must be `direct` or `all`.");
  }
  if (args.focus_depth !== undefined && !table) {
    throw new Error("Argument `focus_depth` requires a `table`.");
  }
  if (args.only_related !== undefined && typeof args.only_related !== "boolean") {
    throw new Error("Argument `only_related` must be a boolean.");
  }
  const viewMode = args.view_mode;
  if (viewMode !== undefined && viewMode !== "all" && viewMode !== "keys" && viewMode !== "compact") {
    throw new Error("Argument `view_mode` must be `all`, `keys`, or `compact`.");
  }
  const layout = args.layout;
  if (layout !== undefined && layout !== "hierarchical" && layout !== "grid" && layout !== "radial") {
    throw new Error("Argument `layout` must be `hierarchical`, `grid`, or `radial`.");
  }
  return { table, focusDepth: args.focus_depth === "all" ? "all" : 1, onlyRelated: args.only_related === true, viewMode, layout };
}
