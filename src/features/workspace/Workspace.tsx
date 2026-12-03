import { memo } from "react";
import { EmptyState } from "../../shared/ds";
import { ObjectView } from "../object-view/ObjectView";
import { SqlConsoleShell } from "../sql-console/SqlConsoleShell";
import { ErDiagramWorkspace } from "../er-diagram/ErDiagramWorkspace";
import { CompareSyncWorkspace } from "../compare-sync/CompareSyncWorkspace";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useTranslation } from "../../hooks/useTranslation";
import { WorkspaceTabBar } from "./WorkspaceTabBar";

const MemoizedObjectView = memo(ObjectView);
const MemoizedSqlConsoleShell = memo(SqlConsoleShell);
const MemoizedErDiagramWorkspace = memo(ErDiagramWorkspace);
const MemoizedCompareSyncWorkspace = memo(CompareSyncWorkspace);

export function Workspace() {
  const { t } = useTranslation();
  const openObjects = useWorkspaceStore((s) => s.openObjects);
  const activeObjectId = useWorkspaceStore((s) => s.activeObjectId);
  
  const active = openObjects.find((o) => o.id === activeObjectId);

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
      {openObjects.length > 0 && <WorkspaceTabBar />}

      {/* Tab contents */}
      <div className="flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
        {/* Keep all SqlConsoleShells mounted to preserve query state in editor tabs */}
        {openObjects.map((o) => {
          if (o.type === "sql-console") {
            const isVisible = o.id === activeObjectId;
            return (
              <div key={o.id} className={isVisible ? "flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col anim-fade" : "hidden"}>
                <MemoizedSqlConsoleShell connId={o.connId} objectId={o.id} />
              </div>
            );
          }
          return null;
        })}

        {/* Keep all ErDiagramWorkspaces mounted to preserve canvas layouts and zooms */}
        {openObjects.map((o) => {
          if (o.type === "er-diagram") {
            const isVisible = o.id === activeObjectId;
            return (
              <div key={o.id} className={isVisible ? "flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col anim-fade" : "hidden"}>
                <MemoizedErDiagramWorkspace connId={o.connId} dbType={o.engine} database={o.database} />
              </div>
            );
          }
          return null;
        })}

        {/* Keep all CompareSyncWorkspaces mounted to preserve comparison state */}
        {openObjects.map((o) => {
          if (o.type === "compare-sync") {
            const isVisible = o.id === activeObjectId;
            return (
              <div key={o.id} className={isVisible ? "flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col anim-fade" : "hidden"}>
                <MemoizedCompareSyncWorkspace sourceConnId={o.connId} />
              </div>
            );
          }
          return null;
        })}

        {/* Keep all table details views mounted to preserve data grid state, filters and scrolls */}
        {openObjects.map((o) => {
          if (o.type === "table" || !o.type) {
            const isVisible = o.id === activeObjectId;
            return (
              <div key={o.id} className={isVisible ? "flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col anim-fade" : "hidden"}>
                <MemoizedObjectView object={o} />
              </div>
            );
          }
          return null;
        })}

        {/* Empty state */}
        {!active && (
          <div className="flex-1 min-h-0 flex items-center justify-center">
            <EmptyState icon="table" title={t("emptyTabTitle")} description={t("emptyTabSubtitle")} />
          </div>
        )}
      </div>
    </div>
  );
}
