import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { describeSchema, listTables } from "../explorer/schemaApi";
import { createSavedQuery } from "../saved-queries/savedQueriesApi";
import { createEgressPolicy, currentEgressPolicy, findBlockedReference, isTableAllowed } from "../../lib/egressPolicy";
import type {
  AgentChatRequest,
  AgentChatResponse,
  AiModelTestResult,
} from "./agentTypes";
import type {
  AgentKnowledgeItem,
  AiModelProfile,
} from "../../stores/settingsStore";
import {
  useSavedQueriesStore,
  type SavedQuery,
} from "../../stores/savedQueriesStore";

const MAX_SCHEMA_TABLES = 60;

export async function sendAgentChatMessage(
  req: AgentChatRequest,
  requestId: string,
  onReady: () => void,
): Promise<AgentChatResponse> {
  const unlisten = await listen<string>("agent-chat-ready", (event) => {
    if (event.payload === requestId) onReady();
  });
  try {
    return await invoke<AgentChatResponse>("agent_chat", {
      messages: req.messages,
      schemaContext: req.schemaContext ?? null,
      activeContext: req.activeContext ?? null,
      modelId: req.modelId ?? null,
      agentSystemPrompt: req.agentSystemPrompt ?? null,
      dbType: req.dbType ?? null,
      agentMode: req.agentMode ?? null,
      rulesContext: req.rulesContext ?? null,
      requestId,
    });
  } finally {
    unlisten();
  }
}

export const cancelAgentChatMessage = (requestId: string): Promise<void> =>
  invoke<void>("cancel_agent_chat", { requestId });

export const fetchProviderModels = (params: {
  provider: string;
  baseUrl: string;
  apiKey: string;
  profileId?: string | null;
}): Promise<string[]> =>
  invoke<string[]>("fetch_provider_models", {
    provider: params.provider,
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    profileId: params.profileId ?? null,
  });

export const testAiModelProfile = (
  profile: AiModelProfile
): Promise<AiModelTestResult> =>
  invoke<AiModelTestResult>("test_ai_model_profile", { profile });

export const openAgentPopoutWindow = (): Promise<string> =>
  invoke<string>("open_agent_popout_window");

export async function saveAgentSqlSnippet(
  name: string,
  sql: string
): Promise<SavedQuery> {
  const saved = await createSavedQuery(name, sql);
  useSavedQueriesStore.getState().addQuery(saved);
  return saved;
}

/**
 * Extracts IDs of Rules, Memories, or Skills explicitly mentioned via `@"Name"` or `@name` in the user's prompt.
 */
export function extractMentionedKnowledgeIds(
  userPrompt: string,
  rules: AgentKnowledgeItem[] = []
): string[] {
  if (!userPrompt?.trim() || !rules || rules.length === 0) return [];
  const lowerPrompt = userPrompt.toLowerCase();
  const matchedIds: string[] = [];

  for (const item of rules) {
    const rawName = (item.name || "").trim();
    if (!rawName) continue;
    const lowerName = rawName.toLowerCase();
    // Strip "Skill: " or "AGENTS.md: " prefix for flexible matching as well
    const shortName = lowerName
      .replace(/^(skill|rule|memory|agents\.md)\s*:\s*/i, "")
      .trim();
    const slug = shortName.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

    if (
      lowerPrompt.includes(`@"${lowerName}"`) ||
      (shortName && lowerPrompt.includes(`@"${shortName}"`)) ||
      lowerPrompt.includes(`@${lowerName}`) ||
      (shortName && lowerPrompt.includes(`@${shortName}`)) ||
      (slug && lowerPrompt.includes(`@${slug}`))
    ) {
      matchedIds.push(item.id);
    }
  }

  return matchedIds;
}

/**
 * Formats all active Rules (`AGENTS.md`), Memories, and Skills (`SKILL.md`)
 * into a structured Markdown context block for the Agent.
 * - Skills are NOT on/off toggles: if pinged via `@"Skill Name"` or attached in `manualIds`,
 *   their full instructions are injected as Explicitly Invoked Skills.
 * - Otherwise, Auto Skills expose their `name` + `description` in the Available Skills Catalog
 *   (and auto-attach when their name/description matches the user's prompt, or can be loaded via `use_skill`).
 */
export function buildActiveRulesContext(
  rules: AgentKnowledgeItem[] = [],
  opts: {
    dbType?: string | null;
    connId?: string | null;
    manualIds?: string[];
    userPrompt?: string | null;
  } = {}
): string {
  if (!rules || rules.length === 0) return "";
  const pingedFromText = extractMentionedKnowledgeIds(
    opts.userPrompt ?? "",
    rules
  );
  const explicitSet = new Set([...(opts.manualIds ?? []), ...pingedFromText]);
  const dbLower = opts.dbType?.trim().toLowerCase() ?? "";
  const connId = opts.connId?.trim() ?? "";

  const matchesScope = (item: AgentKnowledgeItem): boolean => {
    if (explicitSet.has(item.id)) return true;
    if (item.kind !== "skill" && !item.enabled) return false;

    switch (item.scope) {
      case "always":
      case "auto":
        return true;
      case "db-engine":
        return (
          dbLower.length > 0 &&
          (item.db_engines ?? []).some(
            (e) => e.trim().toLowerCase() === dbLower
          )
        );
      case "connection":
        return (
          connId.length > 0 &&
          (item.connection_ids ?? []).some((c) => c.trim() === connId)
        );
      case "manual":
      default:
        return false;
    }
  };

  const sections: string[] = [];

  // Notes saved before a table was blocked must not leak its name to the provider.
  const policy = currentEgressPolicy();
  const isEgressSafe = (item: AgentKnowledgeItem): boolean =>
    !findBlockedReference(policy, `${item.name} ${item.description ?? ""} ${item.content}`);
  const ruleItems = rules.filter(
    (r) => r.kind === "rule" && r.content?.trim() && matchesScope(r) && isEgressSafe(r)
  );
  const memoryItems = rules.filter(
    (m) => m.kind === "memory" && m.content?.trim() && matchesScope(m) && isEgressSafe(m)
  );
  const allSkills = rules.filter(
    (s) => s.kind === "skill" && (s.content?.trim() || s.description?.trim())
  );

  if (ruleItems.length > 0) {
    sections.push(
      `### Project & SQL Rules (AGENTS.md)\n` +
        ruleItems
          .map(
            (r) =>
              `#### ${r.name}${r.description?.trim() ? ` — ${r.description.trim()}` : ""}\n${r.content.trim()}`
          )
          .join("\n\n")
    );
  }

  if (memoryItems.length > 0) {
    sections.push(
      `### Persistent Database Memories\n` +
        `If memories conflict, the ones without an "agent-inferred" label were written or confirmed by the user and win.\n` +
        [...memoryItems]
          .sort((a, b) => Number(a.provenance === "inferred") - Number(b.provenance === "inferred"))
          .map(
            (m) =>
              `- **${m.name}**${m.provenance === "inferred" ? " (agent-inferred, unconfirmed)" : ""}: ${m.content.trim()}`
          )
          .join("\n")
    );
  }

  const explicitSkills = allSkills.filter((s) => explicitSet.has(s.id));
  // Only skills that apply to this engine/connection are listed, and only by name + description.
  const autoCatalogSkills = allSkills.filter(
    (s) => !explicitSet.has(s.id) && s.scope !== "manual" && matchesScope(s)
  );

  if (explicitSkills.length > 0) {
    sections.push(
      `### Explicitly Invoked Skills (SKILL.md — User pinged via @)\n` +
        explicitSkills
          .map(
            (s) =>
              `#### ${s.name}${s.description?.trim() ? `\n*Description: ${s.description.trim()}*` : ""}\n${s.content.trim()}`
          )
          .join("\n\n")
    );
  }

  if (autoCatalogSkills.length > 0) {
    sections.push(
      `### Available Skills Catalog (Auto-Selection by Name & Description)\n` +
        `Call \`use_skill\` with a skill's name to load its full instructions only when it matches the task:\n` +
        autoCatalogSkills
          .map((s) => {
            const desc =
              s.description?.trim() ||
              s.content
                .split("\n")
                .map((l) => l.replace(/^#+\s*/, "").trim())
                .find(Boolean) ||
              "Database skill playbook";
            return `- **${s.name}**: ${desc}`;
          })
          .join("\n")
    );
  }

  return sections.join("\n\n");
}

/**
 * Parses a markdown knowledge file (e.g. `AGENTS.md`, `SKILL.md`, `.mdc`) with optional YAML frontmatter.
 */
export function parseKnowledgeFileText(
  fileName: string,
  rawText: string
): {
  name: string;
  description: string;
  kind: AgentKnowledgeItem["kind"];
  scope: AgentKnowledgeItem["scope"];
  content: string;
} {
  const trimmed = rawText.trim();
  const lowerFile = fileName.toLowerCase();
  let kind: AgentKnowledgeItem["kind"] =
    lowerFile.includes("skill")
      ? "skill"
      : lowerFile.includes("memory")
        ? "memory"
        : "rule";
  let name = fileName.replace(/\.(md|mdc|txt|json)$/i, "") || "Imported Rule";
  let description = "";
  let body = trimmed;

  // Parse optional YAML frontmatter --- ... ---
  if (trimmed.startsWith("---")) {
    const endIdx = trimmed.indexOf("\n---", 3);
    if (endIdx !== -1) {
      const frontmatter = trimmed.slice(3, endIdx).trim();
      body = trimmed.slice(endIdx + 4).trim();
      const nameMatch = frontmatter.match(/^name:\s*["']?([^"'\n]+)["']?/m);
      if (nameMatch?.[1]?.trim()) {
        name = nameMatch[1].trim();
      }
      const descMatch = frontmatter.match(
        /^description:\s*["']?([^"'\n]+)["']?/m
      );
      if (descMatch?.[1]?.trim()) {
        description = descMatch[1].trim();
      }
      const kindMatch = frontmatter.match(
        /^kind:\s*["']?(rule|memory|skill)["']?/m
      );
      if (kindMatch?.[1]) {
        kind = kindMatch[1] as AgentKnowledgeItem["kind"];
      }
    }
  } else {
    // Use first H1 heading if available and filename is generic like AGENTS.md or SKILL.md
    const h1Match = trimmed.match(/^#\s+(.+)$/m);
    if (h1Match?.[1]?.trim()) {
      name = h1Match[1].trim();
    }
  }

  if (!description) {
    const firstProseLine = body
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith("#") && !l.startsWith("---"));
    if (firstProseLine) {
      description = firstProseLine.replace(/^[-*]\s+/, "").slice(0, 180);
    }
  }

  const scope: AgentKnowledgeItem["scope"] =
    kind === "skill" ? "auto" : "always";

  return {
    name,
    description,
    kind,
    scope,
    content: body || trimmed,
  };
}

/**
 * Builds a compact, privacy-safe schema summary for the active connection.
 * Filters out all tables matching `blacklistTables` (case-insensitive) and never reads row data.
 */
export async function buildSafeAgentSchemaContext(
  connId: string,
  blacklistTables: string[] = [],
  namespace?: string | null
): Promise<string> {
  if (!connId) return "";
  const policy = createEgressPolicy(blacklistTables);
  const isAllowed = (name: string) => isTableAllowed(policy, name);
  const ns = namespace?.trim() || undefined;

  try {
    const schemaInfos = await (ns ? describeSchema(connId, ns) : describeSchema(connId));
    const filtered = schemaInfos.filter((t) => isAllowed(t.table_name));
    if (filtered.length > 0) {
      const capped = filtered.slice(0, MAX_SCHEMA_TABLES);
      const lines = capped.map((t) => {
        const cols = (t.columns ?? []).map((c) => {
          let s = `${c.name} ${c.data_type}`;
          if (c.is_pk) s += " [PK]";
          else if (!c.nullable) s += " NOT NULL";
          return s;
        });
        return cols.length > 0
          ? `- ${t.table_name} (${cols.join(", ")})`
          : `- ${t.table_name}`;
      });
      const overflow = filtered.length - capped.length;
      return overflow > 0
        ? `${lines.join("\n")}\n... (${overflow} more tables omitted)`
        : lines.join("\n");
    }
  } catch {
    // Fall back to listTables if describeSchema is unsupported for the engine
  }

  try {
    const tables = await (ns ? listTables(connId, ns) : listTables(connId));
    const filtered = tables.filter((t) => isAllowed(t.name));
    const capped = filtered.slice(0, MAX_SCHEMA_TABLES);
    return capped.map((t) => `- ${t.name}`).join("\n");
  } catch {
    return "";
  }
}
