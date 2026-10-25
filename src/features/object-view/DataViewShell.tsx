import { memo } from "react";
import { DataGridShell } from "./DataGridShell";
import { DocumentView } from "./DocumentView";
import { TextView } from "./TextView";
import { StructureShell } from "./StructureShell";
import { IndexesShell } from "./IndexesShell";
import { DdlShell } from "./DdlShell";
import { SchemaViewFrame } from "./SchemaViewFrame";
import { useWorkspaceStore, objectViewOf } from "../../stores/workspaceStore";
import type { OpenObject } from "../../stores/workspaceStore";

export const DataViewShell = memo(function DataViewShell({ object }: { object: OpenObject }) {
  const isMongo = object.engine === "mongodb";
  const currentView = useWorkspaceStore((s) => objectViewOf(s.objectViews, object));
  const isSchemaView = currentView === "structure" || currentView === "indexes" || currentView === "ddl";

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-surface">
      <div className="flex-1 overflow-hidden flex flex-col">
        {currentView === "table" && <DataGridShell object={object} />}
        {currentView === "tree" && <DocumentView object={object} />}
        {currentView === "text" && <TextView object={object} />}
        {isSchemaView && (
          <SchemaViewFrame object={object}>
            {currentView === "structure" && <StructureShell object={object} />}
            {currentView === "indexes" && <IndexesShell object={object} />}
            {currentView === "ddl" && !isMongo && <DdlShell object={object} />}
          </SchemaViewFrame>
        )}
      </div>
    </div>
  );
});
