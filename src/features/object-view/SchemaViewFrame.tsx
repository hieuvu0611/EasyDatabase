import type { ReactNode } from "react";
import type { OpenObject } from "../../stores/workspaceStore";
import { ObjectViewToolbar } from "./ObjectViewToolbar";

/** Shared frame for Structure / Indexes / DDL: the same toolbar as the data views around any body. */
export function SchemaViewFrame({ object, children }: { object: OpenObject; children: ReactNode }) {
  return (
    <div className="flex-1 overflow-hidden flex flex-col">
      <ObjectViewToolbar object={object} />
      <div className="flex-1 overflow-hidden flex flex-col">{children}</div>
    </div>
  );
}
