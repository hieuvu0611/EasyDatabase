import { create } from "zustand";
import { persist } from "zustand/middleware";

const MAX_TRACE_EVENTS = 300;

export type TracePolicyDecision = "auto" | "approved" | "rejected" | "blocked";

/** One model call or tool execution in a run. Contains ids and metrics, never prompts or row data. */
export interface AgentTraceEvent {
  at: number;
  runId: string;
  kind: "model" | "tool";
  /** Tool name (kind = "tool") or provider label (kind = "model"). */
  name: string;
  callId?: string;
  connId?: string | null;
  policy?: TracePolicyDecision;
  status: "ok" | "error";
  latencyMs: number;
  toolMode?: "native" | "text";
}

interface AgentTraceState {
  events: AgentTraceEvent[];
  record: (event: AgentTraceEvent) => void;
  clear: () => void;
}

export const useAgentTraceStore = create<AgentTraceState>()(
  persist(
    (set) => ({
      events: [],
      record: (event) =>
        set((s) => ({ events: [...s.events, event].slice(-MAX_TRACE_EVENTS) })),
      clear: () => set({ events: [] }),
    }),
    { name: "easydatabase:agent-trace", partialize: (s) => ({ events: s.events }) }
  )
);

/** Counts what a run cost the user: approvals they had to give versus steps that ran on their own. */
export function summarizeRun(events: ReadonlyArray<AgentTraceEvent>, runId: string) {
  const mine = events.filter((e) => e.runId === runId);
  const tools = mine.filter((e) => e.kind === "tool");
  return {
    modelCalls: mine.filter((e) => e.kind === "model").length,
    toolCalls: tools.length,
    manualApprovals: tools.filter((e) => e.policy === "approved" || e.policy === "rejected").length,
    errors: mine.filter((e) => e.status === "error").length,
    totalLatencyMs: mine.reduce((sum, e) => sum + e.latencyMs, 0),
  };
}
