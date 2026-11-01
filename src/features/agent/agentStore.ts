import { create } from "zustand";
import { persist } from "zustand/middleware";
import { buildActionTarget } from "./agentActionTarget";
import { useAgentTraceStore } from "./agentTrace";
import { cancelRun, continueRun, driveRun, executeGuarded, normalizeInterruptedRuns, resumeRunIfReady } from "./agentRun";
import type { AgentContextSnapshot } from "./agentContextStore";
import type {
  AgentChatMessage,
  AgentMode,
  AgentRunState,
  AgentThread,
  AgentToolCall,
} from "./agentTypes";
import type { DbType } from "../../shared/types";

function makeNewThread(title = "New Conversation"): AgentThread {
  const now = Date.now();
  return {
    id: `thread-${now}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

export interface SendMessageParams {
  content: string;
  schemaContext?: string | null;
  activeContext?: string | null;
  modelId?: string | null;
  agentSystemPrompt?: string | null;
  dbType?: DbType | string | null;
  connId?: string | null;
  database?: string | null;
  schema?: string | null;
  rulesContext?: string | null;
  agentMode?: AgentMode;
  /** Snapshots the user shared with this message (kept on the run to detect stale data before writes). */
  sharedContext?: AgentContextSnapshot[];
}

interface AgentStoreState {
  threads: AgentThread[];
  activeThreadId: string;
  selectedModelId: string | null;
  agentMode: AgentMode;
  attachedRuleIds: string[];
  includeSchemaContext: boolean;
  includeActiveTabContext: boolean;
  sending: boolean;
  error: string | null;

  createThread: (initialTitle?: string) => string;
  selectThread: (id: string) => void;
  deleteThread: (id: string) => void;
  clearActiveThread: () => void;
  setSelectedModelId: (modelId: string | null) => void;
  setAgentMode: (mode: AgentMode) => void;
  toggleAttachedRule: (id: string) => void;
  setIncludeSchemaContext: (v: boolean) => void;
  setIncludeActiveTabContext: (v: boolean) => void;
  clearError: () => void;
  sendMessage: (params: SendMessageParams) => Promise<void>;
  approveToolCall: (
    threadId: string,
    messageId: string,
    toolCallId: string
  ) => Promise<void>;
  rejectToolCall: (
    threadId: string,
    messageId: string,
    toolCallId: string
  ) => Promise<void>;
  /** Stop the run of a thread (see `cancelRun`). */
  cancelRun: (threadId: string) => void;
  /** Resume a `budget_exhausted` run with a fresh step budget. */
  continueRun: (threadId: string) => Promise<void>;
}

const SUPERSEDED_MESSAGE = "Superseded by a new user message; not executed.";

function supersedePendingCalls(messages: AgentChatMessage[]): AgentChatMessage[] {
  return messages.map((m) =>
    m.toolCalls?.some((c) => c.status === "pending_approval")
      ? {
          ...m,
          toolCalls: m.toolCalls.map((c) =>
            c.status === "pending_approval"
              ? { ...c, status: "rejected" as const, resultSummary: SUPERSEDED_MESSAGE, feedback: SUPERSEDED_MESSAGE }
              : c
          ),
        }
      : m
  );
}

const initialThread = makeNewThread();

function updateMessageToolCall(
  threads: AgentThread[],
  threadId: string,
  messageId: string,
  toolCallId: string,
  patch: Partial<AgentToolCall>
): AgentThread[] {
  return threads.map((t) => {
    if (t.id !== threadId) return t;
    return {
      ...t,
      updatedAt: Date.now(),
      messages: t.messages.map((m) => {
        if (m.id !== messageId || !m.toolCalls) return m;
        return {
          ...m,
          toolCalls: m.toolCalls.map((tc) =>
            tc.id === toolCallId ? { ...tc, ...patch } : tc
          ),
        };
      }),
    };
  });
}

export const useAgentStore = create<AgentStoreState>()(
  persist(
    (set, get) => ({
      threads: [initialThread],
      activeThreadId: initialThread.id,
      selectedModelId: null,
      agentMode: "auto-safe",
      attachedRuleIds: [],
      includeSchemaContext: true,
      includeActiveTabContext: true,
      sending: false,
      error: null,

      createThread: (initialTitle) => {
        const next = makeNewThread(initialTitle);
        set((state) => ({
          threads: [next, ...state.threads],
          activeThreadId: next.id,
          error: null,
        }));
        return next.id;
      },

      selectThread: (id) => {
        set({ activeThreadId: id, error: null });
      },

      deleteThread: (id) => {
        set((state) => {
          const remaining = state.threads.filter((t) => t.id !== id);
          const sending = state.sending && remaining.some((t) => t.run?.status === "running");
          if (remaining.length === 0) {
            const fresh = makeNewThread();
            return {
              threads: [fresh],
              activeThreadId: fresh.id,
              sending,
              error: null,
            };
          }
          const nextActiveId =
            state.activeThreadId === id
              ? remaining[0].id
              : state.activeThreadId;
          return {
            threads: remaining,
            activeThreadId: nextActiveId,
            sending,
            error: null,
          };
        });
      },

      clearActiveThread: () => {
        set((state) => ({
          threads: state.threads.map((t) =>
            t.id === state.activeThreadId
              ? { ...t, messages: [], run: undefined, updatedAt: Date.now() }
              : t
          ),
          sending: state.sending && state.threads.some((t) => t.id !== state.activeThreadId && t.run?.status === "running"),
          error: null,
        }));
      },

      setSelectedModelId: (selectedModelId) => set({ selectedModelId }),
      setAgentMode: (agentMode) => set({ agentMode }),
      toggleAttachedRule: (id) =>
        set((state) => {
          const exists = state.attachedRuleIds.includes(id);
          return {
            attachedRuleIds: exists
              ? state.attachedRuleIds.filter((r) => r !== id)
              : [...state.attachedRuleIds, id],
          };
        }),
      setIncludeSchemaContext: (includeSchemaContext) =>
        set({ includeSchemaContext }),
      setIncludeActiveTabContext: (includeActiveTabContext) =>
        set({ includeActiveTabContext }),
      clearError: () => set({ error: null }),

      sendMessage: async ({
        content,
        schemaContext,
        activeContext,
        modelId,
        agentSystemPrompt,
        dbType,
        connId,
        database,
        schema,
        rulesContext,
        agentMode,
        sharedContext,
      }) => {
        const trimmed = content.trim();
        if (!trimmed || get().sending) return;

        const now = Date.now();
        const userMsg: AgentChatMessage = {
          id: `msg-${now}-u`,
          role: "user",
          content: trimmed,
          timestamp: now,
          attachedRuleIds:
            get().attachedRuleIds.length > 0
              ? [...get().attachedRuleIds]
              : undefined,
        };

        let targetThreadId = get().activeThreadId;
        let currentThreads = get().threads;
        if (!currentThreads.some((t) => t.id === targetThreadId)) {
          const fresh = makeNewThread();
          currentThreads = [fresh, ...currentThreads];
          targetThreadId = fresh.id;
        }

        const target = buildActionTarget({ connId, dbType, database, schema });
        const requestedMode = agentMode ?? get().agentMode;
        const effectiveMode: AgentMode =
          target?.environment === "production" && requestedMode === "full-auto"
            ? "auto-safe"
            : requestedMode;

        const run: AgentRunState = {
          status: "running",
          stepsUsed: 0,
          context: {
            schemaContext: schemaContext ?? null,
            activeContext: activeContext ?? null,
            modelId: modelId ?? get().selectedModelId,
            agentSystemPrompt: agentSystemPrompt ?? null,
            rulesContext: rulesContext ?? null,
            dbType: dbType ?? null,
            mode: effectiveMode,
            target,
            sharedContext: (sharedContext ?? []).map((c) => ({
              title: c.title,
              objectId: c.objectId,
              version: c.version,
            })),
          },
        };

        set({
          threads: currentThreads.map((t) => {
            if (t.id !== targetThreadId) return t;
            // A new message supersedes proposals still waiting for approval: they must not
            // linger and block the history (or run later against a different conversation state).
            const settled = supersedePendingCalls(t.messages);
            const nextTitle =
              t.messages.length === 0
                ? trimmed.slice(0, 48) + (trimmed.length > 48 ? "…" : "")
                : t.title;
            return {
              ...t,
              title: nextTitle,
              messages: [...settled, userMsg],
              updatedAt: now,
              run,
            };
          }),
          activeThreadId: targetThreadId,
          sending: true,
          error: null,
        });

        await driveRun({ get, set }, targetThreadId);
      },

      approveToolCall: async (threadId, messageId, toolCallId) => {
        const tc = get()
          .threads.find((t) => t.id === threadId)
          ?.messages.find((m) => m.id === messageId)
          ?.toolCalls?.find((c) => c.id === toolCallId);
        if (!tc) return;

        // Claim the call in one synchronous `set`: only the first approval wins.
        let claimed = false;
        set((s) => {
          const current = s.threads
            .find((t) => t.id === threadId)
            ?.messages.find((m) => m.id === messageId)
            ?.toolCalls?.find((c) => c.id === toolCallId);
          if (current?.status !== "pending_approval") return s;
          claimed = true;
          return {
            threads: updateMessageToolCall(
              s.threads,
              threadId,
              messageId,
              toolCallId,
              { status: "running" }
            ),
          };
        });
        if (!claimed) return;

        const runContext = get().threads.find((t) => t.id === threadId)?.run?.context;
        const outcome = await executeGuarded(tc, runContext, { runId: threadId, policy: "approved" });
        set((s) => ({
          threads: updateMessageToolCall(
            s.threads,
            threadId,
            messageId,
            toolCallId,
            {
              status: outcome.status,
              resultSummary: outcome.resultSummary,
              queryResult: outcome.queryResult,
              error: outcome.error,
              feedback: outcome.llmFeedback,
              receipt: outcome.receipt,
            }
          ),
        }));

        await resumeRunIfReady({ get, set }, threadId);
      },

      cancelRun: (threadId) => cancelRun({ get, set }, threadId),
      continueRun: (threadId) => continueRun({ get, set }, threadId),

      rejectToolCall: async (threadId, messageId, toolCallId) => {
        // Only a call still waiting for approval can be rejected.
        let claimed = false;
        let toolName = "tool";
        set((s) => {
          const current = s.threads
            .find((t) => t.id === threadId)
            ?.messages.find((m) => m.id === messageId)
            ?.toolCalls?.find((c) => c.id === toolCallId);
          if (current?.status !== "pending_approval") return s;
          claimed = true;
          toolName = current.name;
          return {
            threads: updateMessageToolCall(
              s.threads,
              threadId,
              messageId,
              toolCallId,
              { status: "rejected", resultSummary: "Rejected by user" }
            ),
          };
        });
        if (!claimed) return;
        useAgentTraceStore.getState().record({
          at: Date.now(), runId: threadId, kind: "tool", name: toolName, callId: toolCallId,
          policy: "rejected", status: "ok", latencyMs: 0,
        });
        await resumeRunIfReady({ get, set }, threadId);
      },
    }),
    {
      name: "easydatabase:agent-chat",
      merge: (persisted, current) => {
        const saved = persisted as Partial<AgentStoreState> | undefined;
        return {
          ...current,
          ...saved,
          threads: saved?.threads ? normalizeInterruptedRuns(saved.threads) : current.threads,
        };
      },
      partialize: (state) => ({
        threads: state.threads.slice(0, 25),
        activeThreadId: state.activeThreadId,
        selectedModelId: state.selectedModelId,
        agentMode: state.agentMode,
        attachedRuleIds: state.attachedRuleIds,
        includeSchemaContext: state.includeSchemaContext,
        includeActiveTabContext: state.includeActiveTabContext,
      }),
    }
  )
);
