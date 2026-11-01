import { cancelAgentChatMessage, sendAgentChatMessage } from "./agentApi";
import { cancelConsoleQuery, runConsoleQuery } from "../sql-console/consoleQueryApi";
import {
  doesToolRequireApproval,
  executeAgentToolCall,
  extractToolCallsFromResponse,
} from "./agentTools";
import { computeActionDigest } from "./agentActionTarget";
import { findStaleSnapshot } from "./shareWithAgent";
import { translations } from "../../lib/i18n/mapping";
import { useSettingsStore } from "../../stores/settingsStore";
import { useAgentTraceStore, type TracePolicyDecision } from "./agentTrace";
import type {
  AgentChatMessage,
  AgentRunContext,
  AgentWireMessage,
  AgentRunState,
  AgentThread,
  AgentToolCall,
} from "./agentTypes";

/** Runs (by context) the user asked to stop; unsupported tools are allowed to finish. A deleted conversation cannot leave a stale stop for a newer run. */
const cancelRequests = new WeakSet<AgentRunContext>();
const modelRequests = new Map<string, { id: string; ready: boolean; cancelling: boolean }>();
type QueryRequest = { id: string; ready: boolean; cancelling: boolean; stopped: boolean; host?: AgentRunHost };
const queryRequests = new Map<string, Set<QueryRequest>>();

function stopQueryRequest(threadId: string, request: QueryRequest): void {
  if (!request.ready || request.cancelling || !request.stopped) return;
  request.cancelling = true;
  void cancelConsoleQuery(request.id).catch((error: unknown) => {
    if (!queryRequests.get(threadId)?.has(request)) return;
    request.cancelling = false;
    const language = useSettingsStore.getState().settings.language || "en";
    request.host?.set(() => ({ error: `${translations[language].agentStopRequestFailed}: ${String(error)}` }));
  });
}

function stopModelRequest(host: AgentRunHost, threadId: string): void {
  const request = modelRequests.get(threadId);
  if (!request?.ready || request.cancelling) return;
  request.cancelling = true;
  void cancelAgentChatMessage(request.id).catch((error: unknown) => {
    if (modelRequests.get(threadId) !== request) return;
    request.cancelling = false;
    const message = error instanceof Error ? error.message : String(error);
    const language = useSettingsStore.getState().settings.language || "en";
    host.set(() => ({ error: `${translations[language].agentStopRequestFailed}: ${message}` }));
  });
}

/** Model calls allowed per user message / approval round. */
export const MAX_TOOL_STEPS = 4;

/** Rough context budget for the replayed transcript (≈15k tokens) and per tool result. */
export const MAX_HISTORY_CHARS = 60_000;
export const MAX_RESULT_CHARS = 6_000;

const TERMINAL_STATUSES: ReadonlySet<AgentToolCall["status"]> = new Set([
  "completed",
  "error",
  "rejected",
]);

/** The slice of the store the run loop reads and writes. */
export interface AgentRunHost {
  get: () => { threads: AgentThread[] };
  set: (
    update: (s: { threads: AgentThread[]; sending: boolean; error: string | null }) => Partial<{
      threads: AgentThread[];
      sending: boolean;
      error: string | null;
    }>
  ) => void;
}

function describeCallResult(tc: AgentToolCall): string {
  const outcome =
    tc.status === "rejected"
      ? (tc.feedback ?? "Rejected by the user. Do not retry it unless the user asks.")
      : (tc.feedback ?? tc.resultSummary ?? "");
  const shown =
    outcome.length > MAX_RESULT_CHARS ? `${outcome.slice(0, MAX_RESULT_CHARS)}… (truncated; re-run the tool for the rest)` : outcome;
  return `Tool \`${tc.name}\` (call ${tc.id}, ${tc.status})\nArguments: ${JSON.stringify(tc.arguments)}\nResult: ${shown}`;
}

/**
 * Rebuilds the transcript the model should see: every assistant tool call is
 * followed by its stored result under the same call ID, so evidence survives
 * across turns and reloads. A message whose calls are not all finished ends the
 * history (nothing to send yet). The backend renders this natively or as text.
 */
export function buildHistory(thread: AgentThread): AgentWireMessage[] {
  const out: AgentWireMessage[] = [];
  for (const m of thread.messages) {
    const calls = m.toolCalls ?? [];
    out.push({
      role: m.role,
      content: m.content,
      ...(calls.length > 0
        ? { tool_calls: calls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments })) }
        : {}),
    });
    if (calls.length === 0) continue;
    if (!calls.every((c) => TERMINAL_STATUSES.has(c.status))) break;
    out.push({
      role: "user",
      content: "",
      tool_results: calls.map((c) => ({ id: c.id, content: describeCallResult(c) })),
    });
  }
  return fitToBudget(out);
}

const wireSize = (m: AgentWireMessage): number =>
  m.content.length +
  (m.tool_results ?? []).reduce((n, r) => n + r.content.length, 0) +
  (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);

/**
 * Keeps the newest part of the transcript that fits the budget, starting on a plain user
 * turn so no tool call is separated from its result. Dropped turns are acknowledged so the
 * model knows evidence was omitted and can re-read it.
 */
export function fitToBudget(messages: AgentWireMessage[], budget = MAX_HISTORY_CHARS): AgentWireMessage[] {
  let total = 0;
  let start = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    total += wireSize(messages[i]);
    if (total > budget && start < messages.length) break;
    start = i;
  }
  const isPlainUser = (m: AgentWireMessage) => m.role === "user" && !m.tool_results;
  while (start < messages.length && !isPlainUser(messages[start])) start++;
  if (start >= messages.length) {
    start = messages.map(isPlainUser).lastIndexOf(true);
    if (start < 0) return messages;
  }
  if (start === 0) return messages;
  const [first, ...rest] = messages.slice(start);
  return [
    { ...first, content: `[${start} earlier message(s) omitted to fit the context budget; re-read data if you need it]\n${first.content}` },
    ...rest,
  ];
}

function patchThread(
  host: AgentRunHost,
  threadId: string,
  fn: (t: AgentThread) => AgentThread
): void {
  host.set((s) => ({
    threads: s.threads.map((t) => (t.id === threadId ? fn({ ...t, updatedAt: Date.now() }) : t)),
  }));
}

function setRun(host: AgentRunHost, threadId: string, patch: Partial<AgentRunState>): void {
  patchThread(host, threadId, (t) => (t.run ? { ...t, run: { ...t.run, ...patch } } : t));
}

function finish(
  host: AgentRunHost,
  threadId: string,
  patch: Partial<AgentRunState>,
  error: string | null = null
): void {
  // A Stop that arrived too late to matter must not cancel the next run.
  const thread = host.get().threads.find((t) => t.id === threadId);
  // A deleted conversation no longer owns global sending/error state. A new
  // conversation may already be running when its old request settles.
  if (!thread) return;
  if (thread.run) cancelRequests.delete(thread.run.context);
  setRun(host, threadId, patch);
  host.set(() => ({ sending: false, error }));
}

function patchCall(
  host: AgentRunHost,
  threadId: string,
  messageId: string,
  callId: string,
  patch: Partial<AgentToolCall>
): void {
  patchThread(host, threadId, (t) => ({
    ...t,
    messages: t.messages.map((m) =>
      m.id !== messageId || !m.toolCalls
        ? m
        : { ...m, toolCalls: m.toolCalls.map((c) => (c.id === callId ? { ...c, ...patch } : c)) }
    ),
  }));
}

/**
 * Runs a tool call, but refuses a write when something the user shared with the
 * agent has changed since: the agent would be editing from stale information.
 */
export async function executeGuarded(
  call: AgentToolCall,
  ctx: AgentRunContext | undefined,
  options: { runId: string; policy: TracePolicyDecision }
): ReturnType<typeof executeAgentToolCall> {
  const started = Date.now();
  const outcome = await runGuarded(call, ctx, options.runId);
  useAgentTraceStore.getState().record({
    at: started,
    runId: options.runId,
    kind: "tool",
    name: call.name,
    callId: call.id,
    connId: call.target?.connId ?? null,
    policy: outcome.status === "error" && outcome.error?.includes("changed since it was shared") ? "blocked" : options.policy,
    status: outcome.status === "error" ? "error" : "ok",
    latencyMs: Date.now() - started,
  });
  return outcome;
}

async function runGuarded(
  call: AgentToolCall,
  ctx: AgentRunContext | undefined,
  runId: string,
): ReturnType<typeof executeAgentToolCall> {
  if ((call.name === "execute_write_query" || call.name === "apply_row_changes") && ctx?.sharedContext.length) {
    const stale = findStaleSnapshot(ctx.sharedContext);
    if (stale) {
      const msg = `"${stale.title}" changed since it was shared (version ${stale.shared} → ${stale.current}). Re-read the current data and share it again before writing.`;
      return { status: "error", resultSummary: msg, llmFeedback: `Write refused: ${msg}`, error: msg };
    }
  }
  const runQuery = async (connId: string, sql: string, namespace: string | undefined, readOnly: boolean) => {
    const request: QueryRequest = { id: crypto.randomUUID(), ready: false, cancelling: false, stopped: ctx ? cancelRequests.has(ctx) : false };
    const requests = queryRequests.get(runId) ?? new Set<QueryRequest>();
    requests.add(request);
    queryRequests.set(runId, requests);
    try {
      return await runConsoleQuery(connId, sql, namespace, request.id, readOnly, () => {
        request.ready = true;
        stopQueryRequest(runId, request);
      }, (message) => {
        request.cancelling = false;
        const language = useSettingsStore.getState().settings.language || "en";
        request.host?.set(() => ({ error: `${translations[language].agentStopRequestFailed}: ${message}` }));
      });
    } catch (error) {
      if (!readOnly && request.stopped) {
        throw new Error(`${String(error)}. The write may have changed data. Check the current data before retrying.`);
      }
      throw error;
    } finally {
      requests.delete(request);
      if (requests.size === 0) queryRequests.delete(runId);
    }
  };
  return executeAgentToolCall(
    call,
    (connId, sql, namespace) => runQuery(connId, sql, namespace, true),
    (connId, sql, namespace) => runQuery(connId, sql, namespace, false),
  );
}

const callSignature = (calls: ReadonlyArray<{ name: string; arguments: unknown }>): string =>
  JSON.stringify(calls.map((c) => [c.name, c.arguments]));

function lastAssistantSignature(thread: AgentThread): string {
  const last = [...thread.messages].reverse().find((m) => m.role === "assistant" && m.toolCalls?.length);
  return last?.toolCalls ? callSignature(last.toolCalls) : "";
}

/**
 * The single loop behind send / approve / reject: ask the model, run the calls
 * that need no approval, stop when approval is needed or the budget is spent.
 * Always leaves `thread.run.status` at a terminal or `awaiting_approval` value.
 */
export async function driveRun(host: AgentRunHost, threadId: string): Promise<void> {
  const initial = host.get().threads.find((t) => t.id === threadId);
  const ctx = initial?.run?.context;
  if (!initial || !ctx) return;
  const isCurrentRun = () => host.get().threads.find((t) => t.id === threadId)?.run?.context === ctx;
  const finishCurrent = (patch: Partial<AgentRunState>, error: string | null = null) => {
    if (isCurrentRun()) finish(host, threadId, patch, error);
  };

  host.set(() => ({ sending: true, error: null }));
  setRun(host, threadId, { status: "running", error: null });
  let steps = initial.run?.stepsUsed ?? 0;

  try {
    while (steps < MAX_TOOL_STEPS) {
      const thread = host.get().threads.find((t) => t.id === threadId);
      if (!thread || !isCurrentRun()) {
        return;
      }
      if (cancelRequests.delete(ctx)) {
        finishCurrent({ status: "cancelled", stepsUsed: steps });
        return;
      }
      const modelStarted = Date.now();
      const request = { id: crypto.randomUUID(), ready: false, cancelling: false };
      modelRequests.set(threadId, request);
      let res;
      try {
        res = await sendAgentChatMessage({
          messages: buildHistory(thread),
          schemaContext: ctx.schemaContext,
          activeContext: ctx.activeContext,
          modelId: ctx.modelId,
          agentSystemPrompt: ctx.agentSystemPrompt,
          dbType: ctx.dbType,
          agentMode: ctx.mode,
          rulesContext: ctx.rulesContext,
        }, request.id, () => {
          if (modelRequests.get(threadId) !== request) return;
          request.ready = true;
          if (cancelRequests.has(ctx)) stopModelRequest(host, threadId);
        });
      } finally {
        if (modelRequests.get(threadId) === request) modelRequests.delete(threadId);
      }
      steps += 1;
      if (!isCurrentRun()) {
        cancelRequests.delete(ctx);
        return;
      }
      if (cancelRequests.delete(ctx)) {
        // The answer to an abandoned step is discarded, not acted on.
        finishCurrent({ status: "cancelled", stepsUsed: steps });
        return;
      }
      useAgentTraceStore.getState().record({
        at: modelStarted,
        runId: threadId,
        kind: "model",
        name: res.provider_label,
        status: "ok",
        latencyMs: Date.now() - modelStarted,
        toolMode: res.tool_mode,
      });
      setRun(host, threadId, { stepsUsed: steps, toolMode: res.tool_mode });

      const wireCalls = extractToolCallsFromResponse(res);
      if (wireCalls.length > 0 && callSignature(wireCalls.map((w) => ({ name: w.name, arguments: w.arguments ?? {} }))) === lastAssistantSignature(thread)) {
        finishCurrent({ status: "failed", error: "The agent repeated the same tool call." }, "The agent repeated the same tool call.");
        return;
      }

      const messageId = `msg-${Date.now()}-${steps}-${Math.random().toString(36).slice(2, 6)}-a`;
      const toolCalls: AgentToolCall[] = wireCalls.map((wc, idx) => {
        const args = wc.arguments ?? {};
        return {
          id: wc.id || `tc-${Date.now()}-${steps}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          name: wc.name,
          arguments: args,
          target: ctx.target,
          digest: computeActionDigest(wc.name, args, ctx.target),
          // A call that failed schema validation is never executed; the model is told why.
          ...(wc.error
            ? { status: "error" as const, resultSummary: wc.error, error: wc.error, feedback: wc.error }
            : {
                status: doesToolRequireApproval(wc.name, ctx.mode, args, ctx.target?.environment)
                  ? ("pending_approval" as const)
                  : ("running" as const),
              }),
        };
      });
      const assistantMsg: AgentChatMessage = {
        id: messageId,
        role: "assistant",
        content: res.content,
        reasoning: res.reasoning ?? null,
        providerLabel: res.provider_label,
        modelId: res.model_id,
        timestamp: Date.now(),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      };
      patchThread(host, threadId, (t) => ({ ...t, messages: [...t.messages, assistantMsg] }));

      if (toolCalls.length === 0) {
        finishCurrent({ status: "completed" });
        return;
      }

      for (const tc of toolCalls) {
        if (!isCurrentRun()) return;
        if (tc.status !== "running") continue;
        if (cancelRequests.has(ctx)) {
          patchCall(host, threadId, messageId, tc.id, {
            status: "rejected",
            resultSummary: CANCELLED_MESSAGE,
            feedback: CANCELLED_MESSAGE,
          });
          continue;
        }
        const outcome = await executeGuarded(tc, ctx, { runId: threadId, policy: "auto" });
        if (!isCurrentRun()) return;
        patchCall(host, threadId, messageId, tc.id, {
          status: outcome.status,
          resultSummary: outcome.resultSummary,
          queryResult: outcome.queryResult,
          error: outcome.error,
          feedback: outcome.llmFeedback,
          receipt: outcome.receipt,
        });
      }

      if (cancelRequests.has(ctx)) {
        finishCurrent({ status: "cancelled", stepsUsed: steps });
        return;
      }
      if (toolCalls.some((c) => c.status === "pending_approval")) {
        finishCurrent({ status: "awaiting_approval", stepsUsed: steps });
        return;
      }
    }
    finishCurrent({ status: "budget_exhausted", stepsUsed: steps });
  } catch (err) {
    if (cancelRequests.has(ctx)) {
      finishCurrent({ status: "cancelled", stepsUsed: steps });
      return;
    }
    const message = err instanceof Error ? err.message : String(err ?? "Unknown error");
    finishCurrent({ status: "failed", error: message }, message);
  }
}

/**
 * Called after an approve/reject decision. Resumes the run once nothing is
 * pending; the status flip is one synchronous `set`, so concurrent decisions
 * resume it exactly once. Each approval round gets a fresh step budget.
 */
export async function resumeRunIfReady(host: AgentRunHost, threadId: string): Promise<void> {
  let claimed = false;
  let stopped = false;
  host.set((s) => ({
    threads: s.threads.map((t) => {
      if (t.id !== threadId || t.run?.status !== "awaiting_approval") return t;
      const unresolved = t.messages.some((m) =>
        m.toolCalls?.some((c) => c.status === "pending_approval" || c.status === "running")
      );
      if (unresolved) return t;
      if (t.run && cancelRequests.has(t.run.context)) {
        stopped = true;
        return t;
      }
      claimed = true;
      return { ...t, run: { ...t.run, status: "running", stepsUsed: 0 } };
    }),
  }));
  if (stopped) finish(host, threadId, { status: "cancelled" });
  else if (claimed) await driveRun(host, threadId);
}

/**
 * Grants a fresh step budget (`MAX_TOOL_STEPS`) to a run that paused at `budget_exhausted`
 * and resumes the loop without requiring a new user message.
 */
export async function continueRun(host: AgentRunHost, threadId: string): Promise<void> {
  let claimed = false;
  host.set((s) => ({
    threads: s.threads.map((t) => {
      if (t.id !== threadId || t.run?.status !== "budget_exhausted") return t;
      claimed = true;
      return { ...t, run: { ...t.run, status: "running", stepsUsed: 0, error: null } };
    }),
  }));
  if (claimed) await driveRun(host, threadId);
}

const CANCELLED_MESSAGE = "Cancelled by the user before it ran.";

const INTERRUPTED_MESSAGE =
  "Interrupted before the result was known. Check the database before retrying; do not run it again blindly.";

/**
 * Threads restored from storage can contain a run or tool call that was in
 * flight when the app closed. Mark them so nothing resumes or retries blindly.
 */
export function normalizeInterruptedRuns(threads: AgentThread[]): AgentThread[] {
  return threads.map((t) => {
    const hasRunningCall = t.messages.some((m) => m.toolCalls?.some((c) => c.status === "running"));
    if (t.run?.status !== "running" && !hasRunningCall) return t;
    return {
      ...t,
      run: t.run ? { ...t.run, status: "failed", error: INTERRUPTED_MESSAGE } : t.run,
      messages: t.messages.map((m) =>
        m.toolCalls?.some((c) => c.status === "running")
          ? {
              ...m,
              toolCalls: m.toolCalls.map((c) =>
                c.status === "running"
                  ? { ...c, status: "error" as const, resultSummary: INTERRUPTED_MESSAGE, error: INTERRUPTED_MESSAGE, feedback: INTERRUPTED_MESSAGE }
                  : c
              ),
            }
          : m
      ),
    };
  });
}

/**
 * Stops the model and supported queries; other started tools are allowed to finish.
 */
export function cancelRun(host: AgentRunHost, threadId: string): void {
  const thread = host.get().threads.find((t) => t.id === threadId);
  if (!thread?.run) return;
  if (thread.run.status !== "running" && thread.run.status !== "awaiting_approval") return;
  for (const request of queryRequests.get(threadId) ?? []) {
    request.stopped = true;
    request.host = host;
    stopQueryRequest(threadId, request);
  }
  cancelRequests.add(thread.run.context);
  setRun(host, threadId, { stopRequested: true });
  if (thread.run.status === "running") {
    stopModelRequest(host, threadId);
  }
  patchThread(host, threadId, (t) => ({
    ...t,
    messages: t.messages.map((m) =>
      m.toolCalls?.some((c) => c.status === "pending_approval")
        ? {
            ...m,
            toolCalls: m.toolCalls.map((c) =>
              c.status === "pending_approval"
                ? { ...c, status: "rejected" as const, resultSummary: CANCELLED_MESSAGE, feedback: CANCELLED_MESSAGE }
                : c
            ),
          }
        : m
    ),
  }));
  if (thread.run.status === "awaiting_approval") void resumeRunIfReady(host, threadId);
}
