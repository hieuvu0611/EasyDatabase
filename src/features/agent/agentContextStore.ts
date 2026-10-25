import { create } from "zustand";

export type AgentContextKind = "sql-selection" | "sql-error" | "grid-selection";

/** Something the user explicitly chose to show the agent, pinned to the object version it came from. */
export interface AgentContextSnapshot {
  id: string;
  kind: AgentContextKind;
  objectId: string;
  connId: string;
  /** Workspace data version of `objectId` when it was shared. */
  version: number;
  title: string;
  summary: string;
}

interface AgentContextState {
  shared: AgentContextSnapshot[];
  /** Replaces an earlier snapshot of the same kind and object. */
  share: (snapshot: AgentContextSnapshot) => void;
  remove: (id: string) => void;
  clear: () => void;
}

export const useAgentContextStore = create<AgentContextState>((set) => ({
  shared: [],
  share: (snapshot) =>
    set((s) => ({
      shared: [
        ...s.shared.filter((x) => !(x.kind === snapshot.kind && x.objectId === snapshot.objectId)),
        snapshot,
      ],
    })),
  remove: (id) => set((s) => ({ shared: s.shared.filter((x) => x.id !== id) })),
  clear: () => set({ shared: [] }),
}));
