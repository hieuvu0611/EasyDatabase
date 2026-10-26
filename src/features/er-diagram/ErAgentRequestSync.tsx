import { useContext, useEffect } from "react";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useTranslation } from "../../hooks/useTranslation";
import { ErStoreContext, useErStore, useErStoreGlobal } from "./erStore";
import { getRelatedTableNames } from "./erRelationFocus";

/** Runs inside the diagram's provider, so actions never target another tab's store. */
export function ErAgentRequestSync({ objectId, connId }: { objectId: string; connId: string }) {
  const { t } = useTranslation();
  const er = useErStore();
  const store = useContext(ErStoreContext) ?? useErStoreGlobal;
  const request = useWorkspaceStore((s) => s.pendingErDiagrams.get(objectId));

  useEffect(() => {
    if (!request || er.loading || er.connectionId !== connId) return;
    const ws = useWorkspaceStore.getState();
    const fail = (error: string) => ws.finishErDiagram(objectId, request.operationId, {
      status: "error", error, tables: [], relationCount: 0,
    });
    if (request.connId !== connId || (request.database && request.database !== er.database)) {
      fail(t("erAgentTargetMismatch"));
      return;
    }
    if (er.error) { fail(er.error); return; }
    if (!er.currentSchema) return;
    if (request.table && !Object.prototype.hasOwnProperty.call(er.currentSchema.tables, request.table)) {
      fail(t("erAgentTableNotFound").replace("{table}", request.table));
      return;
    }

    er.setSelectedTableId(null);
    er.setSelectedEdgeId(null);
    er.setHoveredTableId(null);
    er.setSearchQuery("");
    if (er.focusedTableId || er.onlyRelatedTables) er.clearRelationFilter();
    if (request.viewMode) er.setViewMode(request.viewMode);
    if (request.layout) er.setLayoutMode(request.layout);
    if (request.table) er.setFocusedTable(request.table, request.focusDepth);
    else if (request.onlyRelated) er.setOnlyRelatedTables(true);

    const applied = store.getState();
    const visible = getRelatedTableNames(applied.nodes.map((n) => n.id), applied.edges, applied);
    ws.finishErDiagram(objectId, request.operationId, {
      status: "applied", tables: [...visible],
      relationCount: applied.edges.filter((e) => visible.has(e.source) && visible.has(e.target)).length,
    });
  }, [request, er, store, connId, objectId, t]);

  return null;
}
