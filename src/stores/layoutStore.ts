import { create } from "zustand";
import { persist } from "zustand/middleware";

export type AgentLayoutMode = "dock-right" | "maximized";

interface LayoutState {
  explorerWidth: number;
  setExplorerWidth: (w: number) => void;
  explorerCollapsed: boolean;
  setExplorerCollapsed: (collapsed: boolean) => void;
  toggleExplorer: () => void;
  agentPanelOpen: boolean;
  agentPanelWidth: number;
  agentLayoutMode: AgentLayoutMode;
  setAgentPanelOpen: (open: boolean) => void;
  toggleAgentPanel: () => void;
  setAgentPanelWidth: (w: number) => void;
  setAgentLayoutMode: (mode: AgentLayoutMode) => void;
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set) => ({
      explorerWidth: 280,
      setExplorerWidth: (explorerWidth) => set({ explorerWidth }),
      explorerCollapsed: false,
      setExplorerCollapsed: (explorerCollapsed) => set({ explorerCollapsed }),
      toggleExplorer: () =>
        set((s) => ({ explorerCollapsed: !s.explorerCollapsed })),
      agentPanelOpen: false,
      agentPanelWidth: 420,
      agentLayoutMode: "dock-right",
      setAgentPanelOpen: (agentPanelOpen) => set({ agentPanelOpen }),
      toggleAgentPanel: () =>
        set((s) => ({ agentPanelOpen: !s.agentPanelOpen })),
      setAgentPanelWidth: (agentPanelWidth) => set({ agentPanelWidth }),
      setAgentLayoutMode: (agentLayoutMode) => set({ agentLayoutMode }),
    }),
    {
      name: "easydatabase:layout",
      version: 1,
      // v0 could persist the removed "floating" mode.
      migrate: (persisted) => {
        const state = persisted as Partial<LayoutState>;
        return (state.agentLayoutMode as string) === "floating"
          ? { ...state, agentLayoutMode: "dock-right" as const }
          : state;
      },
    }
  )
);
