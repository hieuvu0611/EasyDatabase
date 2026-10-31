import { memo } from "react";
import { DataViewShell } from "./DataViewShell";
import type { OpenObject } from "../../stores/workspaceStore";
import { DataGridStoreProvider } from "./dataGridStore";

export const ObjectView = memo(function ObjectView({ object }: { object: OpenObject }) {
  return (
    <DataGridStoreProvider objectId={object.id}>
      <div className="flex-1 flex flex-col overflow-hidden">
        <DataViewShell object={object} />
      </div>
    </DataGridStoreProvider>
  );
});
