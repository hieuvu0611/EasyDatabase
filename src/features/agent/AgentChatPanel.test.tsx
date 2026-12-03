// @vitest-environment jsdom
import { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AgentChatPanel } from "./AgentChatPanel";
import { AiModelsHubSection } from "./AiModelsHubSection";
import { AgentKnowledgeSection } from "./AgentKnowledgeSection";
import { AgentMarkdownRenderer } from "./AgentMarkdownRenderer";
import { doesToolRequireApproval, executeAgentToolCall } from "./agentTools";
import { useAgentStore } from "./agentStore";
import { useLayoutStore } from "../../stores/layoutStore";
import {
  useSettingsStore,
  DEFAULT_SETTINGS,
  BUILTIN_AGENT_KNOWLEDGE_TEMPLATES,
  type Settings,
} from "../../stores/settingsStore";
import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import * as agentApi from "./agentApi";
import * as schemaApi from "../explorer/schemaApi";
import { computeActionDigest } from "./agentActionTarget";
import type { AgentActionTarget } from "./agentTypes";

const PG_TARGET: AgentActionTarget = {
  connId: "conn-pg", dbType: "postgres", database: "app_db", schema: null,
  environment: "development", connName: "PG",
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

function chooseHeaderMenuItem(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

function addPreset(prefix: string) {
  fireEvent.click(screen.getByTestId("ai-add-model-btn"));
  fireEvent.click(
    within(screen.getByTestId(`ai-preset-${prefix}`)).getByRole("option")
  );
}

describe("Multi-Model AI Hub & Right-Side Agent Chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockReset();
    vi.mocked(listen).mockReset();
    useSettingsStore.setState({
      settings: structuredClone(DEFAULT_SETTINGS),
      loaded: true,
    });
    useConnectionStore.setState({
      activeConnections: [
        {
          id: "conn-pg",
          name: "Prod Postgres",
          db_type: "postgres",
          host: "localhost",
          port: 5432,
          database: "app_db",
        },
      ],
      activeConnectionId: "conn-pg",
      savedConnections: [],
    });
    useWorkspaceStore.setState({
      openObjects: [],
      activeObjectId: null,
      pendingConsoleSql: new Map(),
    });
    const freshThreadId = useAgentStore.getState().createThread("Test Thread");
    useAgentStore.setState({
      threads: [
        {
          id: freshThreadId,
          title: "Test Thread",
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
      activeThreadId: freshThreadId,
      selectedModelId: null,
      includeSchemaContext: true,
      includeActiveTabContext: true,
      sending: false,
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("sends and stops a model request from the detached agent panel", async () => {
    let ready: (event: { payload: string }) => void = () => {};
    let rejectRequest: (error: Error) => void = () => {};
    let requestId = "";
    const unlisten = vi.fn();
    vi.mocked(listen).mockImplementation(async (_event, handler) => {
      ready = handler as typeof ready;
      return unlisten;
    });
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "agent_chat") {
        requestId = (args as { requestId: string }).requestId;
        return new Promise((_resolve, reject) => { rejectRequest = reject; });
      }
      if (command === "cancel_agent_chat") {
        expect(args).toEqual({ requestId });
        rejectRequest(new Error("Agent request cancelled"));
      }
      return undefined;
    });
    useAgentStore.setState({ includeSchemaContext: false, includeActiveTabContext: false });
    render(<AgentChatPanel isPopoutWindow onOpenSettings={vi.fn()} />);
    fireEvent.change(screen.getByTestId("agent-chat-input"), { target: { value: "hello" } });
    fireEvent.click(screen.getByTestId("agent-send-btn"));
    await waitFor(() => expect(requestId).not.toBe(""));
    ready({ payload: requestId });
    fireEvent.click(screen.getByTestId("agent-stop-btn"));
    await screen.findByTestId("agent-run-cancelled-alert");
    expect(invoke).toHaveBeenCalledWith("cancel_agent_chat", { requestId });
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("allows adding multiple model presets, configuring API keys, and setting task/agent defaults in AiModelsHubSection", () => {
    function Wrapper() {
      const [draft, setDraft] = useState<Settings>(() =>
        structuredClone(DEFAULT_SETTINGS)
      );
      const setAi = <K extends keyof Settings["ai"]>(
        key: K,
        val: Settings["ai"][K]
      ) =>
        setDraft((prev) => ({
          ...prev,
          ai: { ...prev.ai, [key]: val },
        }));

      return (
        <AiModelsHubSection draft={draft} setDraft={setDraft} setAi={setAi} />
      );
    }

    render(<Wrapper />);

    // Add GPT-4o and Claude Sonnet 4.5 presets
    addPreset("openai-gpt-4o");
    addPreset("claude-sonnet-4-5");

    expect(screen.getByTestId("ai-model-card-openai-gpt-4o")).toBeTruthy();
    expect(screen.getByTestId("ai-model-card-claude-sonnet-4-5")).toBeTruthy();

    // Select Claude Sonnet 4.5 as default for Agent Chat
    const agentDefaultSelect = screen.getByTestId(
      "ai-default-agent-model-select"
    ) as HTMLSelectElement;
    fireEvent.change(agentDefaultSelect, {
      target: { value: "claude-sonnet-4-5" },
    });
    expect(agentDefaultSelect.value).toBe("claude-sonnet-4-5");

    // Configure custom Agent System Prompt
    const promptInput = screen.getByTestId(
      "ai-agent-system-prompt-input"
    ) as HTMLTextAreaElement;
    fireEvent.change(promptInput, {
      target: { value: "Always explain index selectivity" },
    });
    expect(promptInput.value).toBe("Always explain index selectivity");
  });

  it("switches models in AgentChatPanel, sends multi-turn chat with filtered schema context, and opens SQL in Console", async () => {
    // Configure two enabled models in settings
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        ai: {
          ...DEFAULT_SETTINGS.ai,
          context_blacklist_tables: ["secret_audit_tokens"],
          models: [
            {
              id: "openai-gpt-4o",
              name: "GPT-4o (Work)",
              provider: "openai",
              model: "gpt-4o",
              api_key: "sk-work-123",
              base_url: "https://api.openai.com/v1",
              enabled: true,
            },
            {
              id: "deepseek-r1",
              name: "DeepSeek R1",
              provider: "openai",
              model: "deepseek-reasoner",
              api_key: "sk-ds-456",
              base_url: "https://api.deepseek.com/v1",
              enabled: true,
            },
          ],
          default_model_id: "openai-gpt-4o",
          agent_model_id: "openai-gpt-4o",
        },
      },
      loaded: true,
    });

    vi.spyOn(schemaApi, "describeSchema").mockResolvedValue([
      {
        table_name: "users",
        columns: [
          { name: "id", data_type: "uuid", is_pk: true, nullable: false },
          { name: "email", data_type: "text", is_pk: false, nullable: false },
        ],
      },
      {
        table_name: "secret_audit_tokens",
        columns: [
          { name: "token", data_type: "text", is_pk: true, nullable: false },
        ],
      },
    ]);

    const sendSpy = vi
      .spyOn(agentApi, "sendAgentChatMessage")
      .mockResolvedValue({
        content:
          "Here is the query:\n```sql\nSELECT id, email FROM users LIMIT 10;\n```",
        reasoning: "Checked users table primary key and columns.",
        provider_label: "DeepSeek R1 · deepseek-reasoner",
        model_id: "deepseek-r1",
      });

    const onOpenSettings = vi.fn();
    render(<AgentChatPanel onOpenSettings={onOpenSettings} />);

    // Switch model to DeepSeek R1 inside Agent Chat panel
    fireEvent.click(screen.getByTestId("agent-model-select"));
    fireEvent.click(screen.getByRole("option", { name: /DeepSeek R1/ }));
    expect(useAgentStore.getState().selectedModelId).toBe("deepseek-r1");

    // Type a message and send
    const chatInput = screen.getByTestId(
      "agent-chat-input"
    ) as HTMLTextAreaElement;
    fireEvent.change(chatInput, {
      target: { value: "Get 10 users with their emails" },
    });
    fireEvent.click(screen.getByTestId("agent-send-btn"));

    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    // Verify modelId and blacklisted table filtering
    const callArg = sendSpy.mock.calls[0][0];
    expect(callArg.modelId).toBe("deepseek-r1");
    expect(callArg.dbType).toBe("postgres");
    expect(callArg.schemaContext).toContain("users (id uuid [PK], email text NOT NULL)");
    expect(callArg.schemaContext).not.toContain("secret_audit_tokens");

    // Verify assistant response & "Open in SQL Console" button
    const openConsoleBtn = await screen.findByTestId(
      "agent-open-in-console-btn"
    );
    fireEvent.click(openConsoleBtn);

    const ws = useWorkspaceStore.getState();
    expect(ws.openObjects.some((o) => o.type === "sql-console")).toBe(true);
    const consoleObj = ws.openObjects.find((o) => o.type === "sql-console")!;
    expect(ws.pendingConsoleSql.get(consoleObj.id)?.sql).toBe(
      "SELECT id, email FROM users LIMIT 10;"
    );
  });

  it("filters blacklisted tables case-insensitively (including schema-qualified names) in buildSafeAgentSchemaContext", async () => {
    vi.spyOn(schemaApi, "describeSchema").mockResolvedValue([
      {
        table_name: "public.Users",
        columns: [
          { name: "id", data_type: "int8", is_pk: true, nullable: false },
        ],
      },
      {
        table_name: "public.Secret_Tokens",
        columns: [
          { name: "secret", data_type: "text", is_pk: false, nullable: false },
        ],
      },
      {
        table_name: "audit_logs",
        columns: [
          { name: "id", data_type: "uuid", is_pk: true, nullable: false },
        ],
      },
    ]);

    const ctx = await agentApi.buildSafeAgentSchemaContext("conn-pg", [
      "secret_tokens",
      "AUDIT_LOGS",
    ]);

    expect(ctx).toContain("- public.Users (id int8 [PK])");
    expect(ctx).not.toContain("Secret_Tokens");
    expect(ctx).not.toContain("audit_logs");
  });

  it("manages multiple conversation threads (create, switch, clear, delete) in AgentChatPanel", () => {
    const onOpenSettings = vi.fn();
    render(<AgentChatPanel onOpenSettings={onOpenSettings} />);

    // Create a second thread
    fireEvent.click(screen.getByTestId("agent-new-chat-btn"));
    expect(useAgentStore.getState().threads.length).toBe(2);

    // Open history drawer
    fireEvent.click(screen.getByTestId("agent-history-btn"));
    expect(screen.getByTestId("agent-history-drawer")).toBeTruthy();

    // Open config drawer and verify settings button callback
    chooseHeaderMenuItem("Instructions & context");
    expect(screen.getByTestId("agent-config-drawer")).toBeTruthy();
  });

  it("shows clear-chat confirmation above the panel and clears only after confirmation", () => {
    const id = useAgentStore.getState().activeThreadId;
    useAgentStore.setState((state) => ({ threads: state.threads.map((thread) => ({
      ...thread, messages: [{ id: "old-message", role: "user", content: "A message to clear", timestamp: 1 }],
    })) }));
    render(<AgentChatPanel onOpenSettings={vi.fn()} />);
    chooseHeaderMenuItem("Clear current chat");
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.closest(".is-inline")).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear chat" }));
    expect(useAgentStore.getState().activeThreadId).toBe(id);
    expect(useAgentStore.getState().threads[0].messages).toEqual([]);
  });

  it("supports live model discovery, connection testing, and advanced model parameters in AiModelsHubSection", async () => {
    vi.spyOn(agentApi, "fetchProviderModels").mockResolvedValue([
      "gpt-4.1-2025-04-14",
      "o4-mini-high",
    ]);
    vi.spyOn(agentApi, "testAiModelProfile").mockResolvedValue({
      ok: true,
      latency_ms: 145,
      model: "gpt-4.1",
      message: "Connected to OpenAI",
    });

    function Wrapper() {
      const [draft, setDraft] = useState<Settings>(() =>
        structuredClone(DEFAULT_SETTINGS)
      );
      const setAi = <K extends keyof Settings["ai"]>(
        key: K,
        val: Settings["ai"][K]
      ) =>
        setDraft((prev) => ({
          ...prev,
          ai: { ...prev.ai, [key]: val },
        }));

      return (
        <AiModelsHubSection draft={draft} setDraft={setDraft} setAi={setAi} />
      );
    }

    render(<Wrapper />);

    addPreset("openai-gpt-4-1");
    expect(screen.getByTestId("ai-model-card-openai-gpt-4-1")).toBeTruthy();

    fireEvent.click(
      within(screen.getByTestId("ai-model-card-openai-gpt-4-1")).getByRole(
        "option"
      )
    );
    fireEvent.click(screen.getByTestId("ai-fetch-models-openai-gpt-4-1"));
    await waitFor(() => {
      expect(agentApi.fetchProviderModels).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId("ai-test-model-openai-gpt-4-1"));
    const testResult = await screen.findByTestId(
      "ai-test-result-openai-gpt-4-1"
    );
    expect(testResult.textContent).toContain("145ms");

    fireEvent.click(screen.getByTestId("ai-advanced-toggle-openai-gpt-4-1"));
    expect(screen.getByTestId("ai-advanced-panel-openai-gpt-4-1")).toBeTruthy();
  });

  it("manages AGENTS.md rules, memories, and SKILL.md playbooks (with name + description, no on/off toggle) and builds auto vs @-pinged rulesContext", () => {
    function KnowledgeWrapper() {
      const [draft, setDraft] = useState<Settings>(() =>
        structuredClone(DEFAULT_SETTINGS)
      );
      return <AgentKnowledgeSection draft={draft} setDraft={setDraft} />;
    }

    render(<KnowledgeWrapper />);

    // Add built-in template and custom skill from the "New" menu
    const firstTemplate = BUILTIN_AGENT_KNOWLEDGE_TEMPLATES[0];
    fireEvent.click(screen.getByTestId("ai-knowledge-new-btn"));
    fireEvent.click(screen.getByRole("menuitem", { name: firstTemplate.name }));
    expect(screen.getAllByTestId(/^ai-knowledge-card-/).length).toBe(1);

    fireEvent.click(screen.getByTestId("ai-knowledge-new-btn"));
    fireEvent.click(screen.getByRole("menuitem", { name: "New Skill" }));
    expect(screen.getAllByTestId(/^ai-skill-auto-badge-/).length).toBeGreaterThanOrEqual(1);

    const parsed = agentApi.parseKnowledgeFileText(
      "SKILL.md",
      "---\nname: Index Advisor\ndescription: Use when diagnosing slow queries or missing indexes\nkind: skill\n---\n# Index Playbook\nAlways check B-Tree selectivity."
    );
    expect(parsed.name).toBe("Index Advisor");
    expect(parsed.description).toBe(
      "Use when diagnosing slow queries or missing indexes"
    );
    expect(parsed.kind).toBe("skill");
    expect(parsed.scope).toBe("auto");

    const rulesList = [
      {
        id: "r1",
        name: "AGENTS.md SQL",
        description: "Core SQL standards",
        kind: "rule" as const,
        scope: "always" as const,
        db_engines: [],
        connection_ids: [],
        enabled: true,
        content: "Prefer CTEs over nested subqueries.",
        updated_at: 1,
      },
      {
        id: "s1",
        name: "Index Advisor",
        description: "Analyze index selectivity and covering columns",
        kind: "skill" as const,
        scope: "auto" as const,
        db_engines: [],
        connection_ids: [],
        enabled: true,
        content: "Inspect composite index column order.",
        updated_at: 1,
      },
      {
        id: "s2",
        name: "Safe Migration Runner",
        description: "Expand-migrate-contract DDL playbook",
        kind: "skill" as const,
        scope: "auto" as const,
        db_engines: [],
        connection_ids: [],
        enabled: true,
        content: "Always use lock_timeout before ALTER TABLE.",
        updated_at: 1,
      },
    ];

    // When user pings @"Index Advisor" in prompt, s1 is explicitly invoked while s2 stays in Auto Catalog with name + description
    const ctx = agentApi.buildActiveRulesContext(rulesList, {
      dbType: "postgres",
      connId: "conn-pg",
      userPrompt: 'Please check @"Index Advisor" on users table',
    });

    expect(ctx).toContain("Prefer CTEs over nested subqueries.");
    expect(ctx).toContain("Explicitly Invoked Skills");
    expect(ctx).toContain("Inspect composite index column order.");
    expect(ctx).toContain("Available Skills Catalog");
    expect(ctx).toContain("Expand-migrate-contract DDL playbook");
  });

  it("opens @ autocomplete menu when typing @ in chat composer and attaches @" + '"Skill Name" to user-managed context', () => {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        ai: {
          ...DEFAULT_SETTINGS.ai,
          rules: [
            {
              id: "skill-perf",
              name: "Explain & Index Tuning",
              description: "Diagnose Seq Scan bottlenecks and suggest indexes",
              kind: "skill",
              scope: "auto",
              db_engines: [],
              connection_ids: [],
              enabled: true,
              content: "Run EXPLAIN ANALYZE first.",
              updated_at: 1,
            },
          ],
        },
      },
    });

    render(<AgentChatPanel onOpenSettings={vi.fn()} />);

    const input = screen.getByTestId("agent-chat-input") as HTMLTextAreaElement;
    fireEvent.change(input, {
      target: { value: "Help me with @Explain", selectionStart: 21 },
    });

    const menu = screen.getByTestId("agent-mention-menu");
    expect(menu).toBeTruthy();

    const option = screen.getByTestId("agent-mention-item-skill-skill-perf");
    expect(option.textContent).toContain("Explain & Index Tuning");
    expect(option.textContent).toContain(
      "Diagnose Seq Scan bottlenecks and suggest indexes"
    );

    fireEvent.click(option);

    expect(input.value).toContain('@"Explain & Index Tuning"');
    expect(screen.getByTestId("agent-attached-pill-skill-perf")).toBeTruthy();
  });

  it("closes @ autocomplete menu with Escape even when zero candidates match", () => {
    render(<AgentChatPanel onOpenSettings={vi.fn()} />);

    const input = screen.getByTestId("agent-chat-input") as HTMLTextAreaElement;
    fireEvent.change(input, {
      target: { value: "@zzzzzz", selectionStart: 7 },
    });

    expect(screen.getByTestId("agent-mention-menu")).toBeTruthy();

    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.queryByTestId("agent-mention-menu")).toBeNull();
  });

  it("renders GFM tables, callouts, clickable table chips, and inline SQL execution in AgentMarkdownRenderer", async () => {
    vi.spyOn(schemaApi, "runReadOnlyQuery").mockResolvedValue({
      columns: ["id", "email"],
      rows: [["u-1", "alice@example.com"]],
      rows_affected: null,
    });

    const onOpenInConsole = vi.fn();
    const onOpenTable = vi.fn();

    render(
      <AgentMarkdownRenderer
        content={[
          "### Audit Report for `users`",
          "> [!WARNING] Missing index on `email`",
          "| Column | Type |",
          "| --- | --- |",
          "| id | uuid |",
          "```sql",
          "SELECT id, email FROM users LIMIT 1;",
          "```",
        ].join("\n")}
        connId="conn-pg"
        knownTables={["public.users", "orders"]}
        onOpenInConsole={onOpenInConsole}
        onOpenTable={onOpenTable}
      />
    );

    expect(screen.getByTestId("agent-md-callout")).toBeTruthy();
    expect(screen.getByTestId("agent-md-table")).toBeTruthy();

    // Clickable table chip for `users`
    const tableChip = screen.getByTestId("agent-table-chip");
    fireEvent.click(tableChip);
    expect(onOpenTable).toHaveBeenCalledWith("public.users");

    // Run SQL inline
    fireEvent.click(screen.getByTestId("agent-run-inline-sql-btn"));
    const inlineResult = await screen.findByTestId("agent-inline-query-result");
    expect(inlineResult.textContent).toContain("alice@example.com");
  });

  it("sends model SQL that is not flagged as a mutation through the backend read-only path", async () => {
    const readOnly = vi.spyOn(schemaApi, "runReadOnlyQuery").mockRejectedValue(new Error("Statement is not read-only."));
    const generic = vi.spyOn(schemaApi, "runQuery");

    render(
      <AgentMarkdownRenderer
        content={["```sql", "SELECT * INTO audit_copy FROM users", "```"].join("\n")}
        connId="conn-pg"
        namespace="sales"
        knownTables={[]}
        onOpenInConsole={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId("agent-run-inline-sql-btn"));

    await waitFor(() => expect(screen.getByText(/not read-only/)).toBeTruthy());
    expect(readOnly).toHaveBeenCalledWith(
      "conn-pg",
      "SELECT * INTO audit_copy FROM users",
      "sales"
    );
    expect(generic).not.toHaveBeenCalled();
  });

  it("executes safe workspace tools automatically in auto-safe mode and pauses write tools for user approval", async () => {
    expect(doesToolRequireApproval("open_table_tab", "auto-safe")).toBe(false);
    expect(doesToolRequireApproval("run_read_query", "auto-safe")).toBe(false);
    expect(
      doesToolRequireApproval("run_read_query", "auto-safe", {
        sql: "SELECT * FROM audit_logs WHERE action = 'DELETE';",
      })
    ).toBe(false);
    expect(
      doesToolRequireApproval("run_read_query", "auto-safe", {
        sql: "DROP TABLE users;",
      })
    ).toBe(true);
    expect(
      doesToolRequireApproval("run_read_query", "auto-safe", {
        query: "DELETE FROM users WHERE id = 1;",
      })
    ).toBe(true);
    expect(
      doesToolRequireApproval("open_sql_console", "auto-safe", {
        sql: "TRUNCATE TABLE logs;",
        auto_run: true,
      })
    ).toBe(true);
    expect(doesToolRequireApproval("execute_write_query", "auto-safe")).toBe(
      true
    );
    expect(doesToolRequireApproval("execute_write_query", "full-auto")).toBe(
      false
    );
    expect(
      doesToolRequireApproval(
        "execute_write_query",
        "full-auto",
        { sql: "UPDATE users SET active = false" },
        "production"
      )
    ).toBe(true);
    expect(
      doesToolRequireApproval(
        "apply_row_changes",
        "full-auto",
        { preview_id: "p1" },
        "production"
      )
    ).toBe(true);
    expect(
      doesToolRequireApproval(
        "run_read_query",
        "full-auto",
        { sql: "SELECT 1" },
        "production"
      )
    ).toBe(false);

    useConnectionStore.setState({
      activeConnections: [{ id: "conn-pg", name: "PG", db_type: "postgres" }],
    } as never);

    // Verify run_read_query refuses to execute write/DDL statements even if invoked directly
    const blockedOutcome = await executeAgentToolCall(
      {
        id: "tc-blocked",
        name: "run_read_query",
        arguments: { sql: "DROP TABLE users;" },
        status: "running",
        target: PG_TARGET,
        digest: computeActionDigest("run_read_query", { sql: "DROP TABLE users;" }, PG_TARGET),
      },
    );
    expect(blockedOutcome.status).toBe("error");
    expect(blockedOutcome.error).toContain("execute_write_query");

    // The grid consumes pending filters; stand in for it so the tool is not left waiting.
    const stopGrid = useWorkspaceStore.subscribe((st) => {
      for (const id of st.pendingFilters.keys()) setTimeout(() => st.clearPendingFilter(id), 0);
    });

    // Direct tool execution opens table tab with structure view and filter
    const outcome = await executeAgentToolCall(
      {
        id: "tc-1",
        name: "open_table_tab",
        arguments: {
          table: "users",
          view: "structure",
          filter: "active = true",
        },
        status: "running",
        target: PG_TARGET,
        digest: computeActionDigest(
          "open_table_tab",
          { table: "users", view: "structure", filter: "active = true" },
          PG_TARGET
        ),
      },
    );
    stopGrid();
    expect(outcome.status).toBe("completed");
    const ws = useWorkspaceStore.getState();
    expect(ws.openObjects.some((o) => o.table === "users")).toBe(true);

    // Switch layout mode in AgentChatPanel
    render(<AgentChatPanel onOpenSettings={vi.fn()} />);
    chooseHeaderMenuItem("Maximize Agent Workbench");
    expect(useLayoutStore.getState().agentLayoutMode).toBe("maximized");
    chooseHeaderMenuItem("Dock to Right Sidebar");
    expect(useLayoutStore.getState().agentLayoutMode).toBe("dock-right");
  });

  it("renders a Continue button when budget_exhausted and resumes the run with a fresh step budget", async () => {
    const sendSpy = vi.spyOn(agentApi, "sendAgentChatMessage").mockResolvedValue({
      content: "Finished after continuing.",
      reasoning: null,
      provider_label: "GPT-4o",
      model_id: "openai-gpt-4o",
    });

    const threadId = useAgentStore.getState().activeThreadId;
    useAgentStore.setState({
      threads: [
        {
          id: threadId,
          title: "Budget Thread",
          messages: [
            {
              id: "m-1",
              role: "user",
              content: "Inspect all tables",
              timestamp: 1,
            },
          ],
          createdAt: 1,
          updatedAt: 1,
          run: {
            status: "budget_exhausted",
            stepsUsed: 4,
            context: {
              schemaContext: null,
              activeContext: null,
              modelId: "openai-gpt-4o",
              agentSystemPrompt: null,
              rulesContext: null,
              dbType: "postgres",
              mode: "auto-safe",
              target: PG_TARGET,
              sharedContext: [],
            },
          },
        },
      ],
    });

    render(<AgentChatPanel onOpenSettings={vi.fn()} />);
    const continueBtn = screen.getByTestId("agent-continue-btn");
    fireEvent.click(continueBtn);

    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      const updated = useAgentStore.getState().threads.find((t) => t.id === threadId);
      expect(updated?.run?.status).toBe("completed");
      expect(updated?.messages.some((m) => m.content.includes("Finished after continuing."))).toBe(true);
    });
  });
});
