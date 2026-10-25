import { describe, it, expect } from "vitest";
import { buildActiveRulesContext } from "./agentApi";
import { buildHistory, fitToBudget, MAX_RESULT_CHARS } from "./agentRun";
import type { AgentKnowledgeItem } from "../../stores/settingsStore";
import type { AgentThread, AgentWireMessage } from "./agentTypes";

const skill = (over: Partial<AgentKnowledgeItem>): AgentKnowledgeItem => ({
  id: "s", name: "Skill", kind: "skill", scope: "auto", db_engines: [], connection_ids: [],
  enabled: true, content: "STEP 1: very long playbook body", description: "Does a thing", updated_at: 1, ...over,
});

describe("skills are loaded on demand", () => {
  it("lists only name and description in the catalog, never the instructions", () => {
    const ctx = buildActiveRulesContext([skill({})], { connId: "A", dbType: "postgres" });
    expect(ctx).toContain("**Skill**: Does a thing");
    expect(ctx).not.toContain("STEP 1");
  });

  it("lists only skills that apply to the current engine and connection", () => {
    const rules = [
      skill({ id: "pg", name: "PgOnly", scope: "db-engine", db_engines: ["postgres"] }),
      skill({ id: "my", name: "MysqlOnly", scope: "db-engine", db_engines: ["mysql"] }),
      skill({ id: "c1", name: "ConnA", scope: "connection", connection_ids: ["A"] }),
      skill({ id: "c2", name: "ConnB", scope: "connection", connection_ids: ["B"] }),
    ];
    const ctx = buildActiveRulesContext(rules, { connId: "A", dbType: "postgres" });
    expect(ctx).toContain("PgOnly");
    expect(ctx).toContain("ConnA");
    expect(ctx).not.toContain("MysqlOnly");
    expect(ctx).not.toContain("ConnB");
  });

  it("still injects the full body of a skill the user pinged", () => {
    const ctx = buildActiveRulesContext([skill({})], { connId: "A", dbType: "postgres", manualIds: ["s"] });
    expect(ctx).toContain("STEP 1");
  });
});

describe("history fits a context budget", () => {
  const turn = (i: number, size: number): AgentWireMessage[] => [
    { role: "user", content: `question ${i} ${"x".repeat(size)}` },
    { role: "assistant", content: `answer ${i}` },
  ];

  it("drops the oldest turns, starts on a user turn, and says that turns were omitted", () => {
    const all = [...turn(1, 400), ...turn(2, 400), ...turn(3, 400)];
    const fitted = fitToBudget(all, 1000);
    expect(fitted[0].role).toBe("user");
    expect(fitted[0].content).toContain("omitted");
    expect(fitted.map((m) => m.content).join()).toContain("question 3");
    expect(fitted.map((m) => m.content).join()).not.toContain("question 1");
  });

  it("never starts on a tool result or separates a call from its result", () => {
    const all: AgentWireMessage[] = [
      { role: "user", content: "old question" },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "list_tables", arguments: {} }] },
      { role: "user", content: "", tool_results: [{ id: "c1", content: "x".repeat(900) }] },
      { role: "assistant", content: "done" },
      { role: "user", content: "new question" },
    ];
    const fitted = fitToBudget(all, 300);
    expect(fitted[0].tool_results).toBeUndefined();
    expect(fitted.some((m) => m.tool_results) && !fitted.some((m) => m.tool_calls)).toBe(false);
  });

  it("returns short histories unchanged", () => {
    const all = turn(1, 10);
    expect(fitToBudget(all, 1000)).toEqual(all);
  });

  it("truncates a huge tool result and tells the model it was cut", () => {
    const thread: AgentThread = {
      id: "t", title: "t", createdAt: 1, updatedAt: 1,
      messages: [
        { id: "u", role: "user", content: "go", timestamp: 1 },
        { id: "a", role: "assistant", content: "", timestamp: 2,
          toolCalls: [{ id: "c", name: "run_read_query", arguments: {}, status: "completed", feedback: "r".repeat(MAX_RESULT_CHARS * 2) }] },
      ],
    };
    const result = buildHistory(thread).at(-1)?.tool_results?.[0].content ?? "";
    expect(result.length).toBeLessThan(MAX_RESULT_CHARS + 400);
    expect(result).toContain("truncated");
  });
});
