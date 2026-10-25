import { Fragment, type ReactElement } from "react";
import { BookOpen, Brain, Database, FileCode2, Table2, Wand2 } from "lucide-react";
import type { AgentKnowledgeItem } from "../../stores/settingsStore";
import { useTranslation } from "../../hooks/useTranslation";
import { EmptyState, IconTile, ListRow, Popover, SectionLabel, TypeChip } from "../../shared/ds";
import type { TranslationKey } from "../../lib/i18n/mapping";

export interface MentionCandidate {
  id: string;
  kind: "skill" | "rule" | "memory" | "schema" | "tab" | "table";
  label: string;
  description: string;
  insertText: string;
  ruleId?: string;
  tableName?: string;
}

type MentionGroup = "context" | "tables" | "rules" | "skills";

const MAX_MENTION_RESULTS = 12;
const MENTION_GROUP_ORDER: MentionGroup[] = ["context", "tables", "rules", "skills"];
const MENTION_GROUP_LABEL: Record<MentionGroup, TranslationKey> = {
  context: "agentMentionGroupContext",
  tables: "agentMentionGroupTables",
  rules: "agentMentionGroupRules",
  skills: "agentMentionGroupSkills",
};

function mentionGroupOf(kind: MentionCandidate["kind"]): MentionGroup {
  if (kind === "schema" || kind === "tab") return "context";
  if (kind === "table") return "tables";
  if (kind === "skill") return "skills";
  return "rules";
}

/** Stable ordering shared by the menu and the keyboard navigation index. */
export function orderMentionCandidates(list: MentionCandidate[]): MentionCandidate[] {
  return MENTION_GROUP_ORDER.flatMap((g) => list.filter((c) => mentionGroupOf(c.kind) === g));
}

export function extractActiveMentionQuery(text: string): {
  active: boolean;
  query: string;
  startIndex: number;
} {
  if (!text) return { active: false, query: "", startIndex: -1 };
  // Match trailing @token or @"partial name at end of string
  const quotedMatch = text.match(/(?:^|\s)@"([^"]*)$/);
  if (quotedMatch && quotedMatch.index !== undefined) {
    const atPos = text.lastIndexOf('@"');
    return {
      active: true,
      query: quotedMatch[1].toLowerCase(),
      startIndex: atPos,
    };
  }
  const simpleMatch = text.match(/(?:^|\s)@([^\s"@]*)$/);
  if (simpleMatch && simpleMatch.index !== undefined) {
    const atPos = text.lastIndexOf("@");
    return {
      active: true,
      query: simpleMatch[1].toLowerCase(),
      startIndex: atPos,
    };
  }
  return { active: false, query: "", startIndex: -1 };
}

export function buildMentionCandidates(opts: {
  query: string;
  rules: AgentKnowledgeItem[];
  knownTables: string[];
  connName?: string | null;
  activeTabLabel?: string | null;
}): MentionCandidate[] {
  const q = opts.query.trim().toLowerCase();
  const candidates: MentionCandidate[] = [];

  // 1. Skills first (with name + description)
  for (const item of opts.rules) {
    if (item.kind !== "skill") continue;
    const desc =
      item.description?.trim() ||
      item.content
        .split("\n")
        .map((l) => l.replace(/^#+\s*/, "").trim())
        .find(Boolean) ||
      "SKILL.md playbook";
    candidates.push({
      id: `skill-${item.id}`,
      kind: "skill",
      label: item.name,
      description: desc,
      insertText: `@"${item.name}" `,
      ruleId: item.id,
    });
  }

  // 2. Rules (AGENTS.md) & Memories
  for (const item of opts.rules) {
    if (item.kind === "skill") continue;
    const desc =
      item.description?.trim() ||
      item.content
        .split("\n")
        .map((l) => l.replace(/^#+\s*/, "").trim())
        .find(Boolean) ||
      "AGENTS.md rule";
    candidates.push({
      id: `${item.kind}-${item.id}`,
      kind: item.kind,
      label: item.name,
      description: desc,
      insertText: `@"${item.name}" `,
      ruleId: item.id,
    });
  }

  // 3. Context sources (@schema, @active-tab, @table)
  if (opts.connName) {
    candidates.push({
      id: "ctx-schema",
      kind: "schema",
      label: `schema (${opts.connName})`,
      description: "Attach active database schema metadata to context",
      insertText: "",
    });
  }
  if (opts.activeTabLabel) {
    candidates.push({
      id: "ctx-tab",
      kind: "tab",
      label: `tab (${opts.activeTabLabel})`,
      description: "Attach active workspace tab SQL/table to context",
      insertText: "",
    });
  }
  for (const tbl of opts.knownTables.slice(0, 30)) {
    candidates.push({
      id: `tbl-${tbl}`,
      kind: "table",
      label: tbl,
      description: `Database table \`${tbl}\``,
      insertText: `\`${tbl}\` `,
      tableName: tbl,
    });
  }

  const matched = q
    ? candidates.filter(
        (c) =>
          c.label.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          c.kind.toLowerCase().includes(q)
      )
    : candidates;
  return orderMentionCandidates(matched.slice(0, MAX_MENTION_RESULTS));
}

interface AgentMentionMenuProps {
  candidates: MentionCandidate[];
  selectedIndex: number;
  onSelect: (candidate: MentionCandidate) => void;
}

const KIND_ICON: Record<MentionCandidate["kind"], { icon: ReactElement; tone: "accent" | "success" }> = {
  skill: { icon: <Wand2 size={14} style={{ color: "var(--icon-purple)" }} />, tone: "accent" },
  rule: { icon: <BookOpen size={14} style={{ color: "var(--icon-amber)" }} />, tone: "accent" },
  memory: { icon: <Brain size={14} style={{ color: "var(--icon-purple)" }} />, tone: "accent" },
  schema: { icon: <Database size={14} style={{ color: "var(--icon-green)" }} />, tone: "success" },
  tab: { icon: <FileCode2 size={14} style={{ color: "var(--icon-teal)" }} />, tone: "success" },
  table: { icon: <Table2 size={14} style={{ color: "var(--icon-blue)" }} />, tone: "accent" },
};

/** Popover anchored to the composer (opens above it) listing grouped mention candidates. */
export function AgentMentionMenu({ candidates, selectedIndex, onSelect }: AgentMentionMenuProps) {
  const { t } = useTranslation();

  return (
    <div data-testid="agent-mention-menu">
      <Popover
        title={t("agentMentionMenuTitle")}
        arrow={false}
        width={380}
        style={{ position: "absolute", left: 8, bottom: "calc(100% + 4px)", maxWidth: "calc(100% - 16px)" }}
      >
        {candidates.length === 0 ? (
          <EmptyState size="inline" title={t("agentMentionNoMatch")} />
        ) : (
          <div role="listbox" style={{ maxHeight: 280, overflowY: "auto" }}>
            {MENTION_GROUP_ORDER.map((group) => {
              const items = candidates.filter((c) => mentionGroupOf(c.kind) === group);
              if (items.length === 0) return null;
              return (
                <Fragment key={group}>
                  <SectionLabel count={items.length}>{t(MENTION_GROUP_LABEL[group])}</SectionLabel>
                  {items.map((cand) => {
                    const meta = KIND_ICON[cand.kind];
                    const quoted = cand.kind === "skill" || cand.kind === "rule" || cand.kind === "memory";
                    return (
                      <div
                        key={cand.id}
                        data-testid={`agent-mention-item-${cand.id}`}
                        onClick={() => onSelect(cand)}
                      >
                        <ListRow
                          density="comfortable"
                          selected={candidates.indexOf(cand) === selectedIndex}
                          leading={<IconTile icon={meta.icon} size="sm" tone={meta.tone} />}
                          label={quoted ? `@"${cand.label}"` : `@${cand.label}`}
                          description={cand.description}
                          badges={<TypeChip>{cand.kind}</TypeChip>}
                        />
                      </div>
                    );
                  })}
                </Fragment>
              );
            })}
          </div>
        )}
      </Popover>
    </div>
  );
}
