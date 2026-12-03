import { useState, useRef, type ChangeEvent } from "react";
import { BookOpen, Brain, Plus, Upload, Wand2 } from "lucide-react";
import {
  BUILTIN_AGENT_KNOWLEDGE_TEMPLATES,
  type AgentKnowledgeItem,
  type Settings,
} from "../../stores/settingsStore";
import { useToast } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import {
  Badge, Button, EmptyState, IconButton, Input, ListRow, MenuButton, Switch, Tabs, type MenuEntry,
} from "../../shared/ds";
import { parseKnowledgeFileText } from "./agentApi";
import { AgentKnowledgeEditor } from "./AgentKnowledgeEditor";

interface AgentKnowledgeSectionProps {
  draft: Settings;
  setDraft: React.Dispatch<React.SetStateAction<Settings>>;
  /** Import lives in Settings; the Agent drawer does not render this component. */
  showImport?: boolean;
}

type KnowledgeKind = AgentKnowledgeItem["kind"];
type NewItem = Omit<AgentKnowledgeItem, "id" | "updated_at">;

const KIND_ICON: Record<KnowledgeKind, React.ReactElement> = {
  rule: <BookOpen size={16} style={{ color: "var(--icon-amber)" }} />,
  memory: <Brain size={16} style={{ color: "var(--icon-purple)" }} />,
  skill: <Wand2 size={16} style={{ color: "var(--icon-purple)" }} />,
};

const blankItem = (kind: KnowledgeKind, name: string, content: string): NewItem => ({
  name,
  description: "",
  kind,
  scope: kind === "skill" ? "auto" : "always",
  db_engines: [],
  connection_ids: [],
  enabled: true,
  content,
});

export function AgentKnowledgeSection({ draft, setDraft, showImport = true }: AgentKnowledgeSectionProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [tab, setTab] = useState<KnowledgeKind>("rule");
  const [openId, setOpenId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const rules = draft.ai.rules ?? [];
  const visible = rules.filter((r) => r.kind === tab);
  const countOf = (kind: KnowledgeKind) => rules.filter((r) => r.kind === kind).length;

  const patchRules = (fn: (list: AgentKnowledgeItem[]) => AgentKnowledgeItem[]) =>
    setDraft((prev) => ({ ...prev, ai: { ...prev.ai, rules: fn(prev.ai.rules ?? []) } }));

  const addItem = (partial: NewItem) => {
    const now = Date.now();
    const id = `know-${now}-${Math.random().toString(36).slice(2, 6)}`;
    patchRules((list) => [{ ...partial, id, updated_at: now }, ...list]);
    setTab(partial.kind);
    setOpenId(id);
  };

  const updateItem = (id: string, patch: Partial<AgentKnowledgeItem>) =>
    patchRules((list) =>
      list.map((r) => {
        if (r.id !== id) return r;
        // Editing an agent-inferred item is the user taking ownership of it.
        const confirmed = r.provenance === "inferred" && ("content" in patch || "name" in patch);
        return { ...r, ...patch, ...(confirmed ? { provenance: "user" as const } : {}), updated_at: Date.now() };
      })
    );

  const removeItem = (id: string) => patchRules((list) => list.filter((r) => r.id !== id));

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = parseKnowledgeFileText(file.name, await file.text());
      addItem({
        name: parsed.name,
        description: parsed.description,
        kind: parsed.kind,
        scope: parsed.scope,
        db_engines: [],
        connection_ids: [],
        enabled: true,
        content: parsed.content,
      });
      toast(`${t("aiKnowledgeImportedToast")}: ${parsed.name}`, "success");
    } catch (err) {
      toast(`${t("agentImportFailed")}: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      e.target.value = "";
    }
  };

  const newMenu: MenuEntry[] = [
    { heading: t("aiKnowledgeNewHeading") },
    {
      label: t("aiKnowledgeAddRuleBtn"), icon: KIND_ICON.rule,
      onSelect: () => addItem(blankItem("rule", t("aiKnowledgeKindRule"), "# SQL & Database Rule (AGENTS.md)\n- ")),
    },
    {
      label: t("aiKnowledgeAddMemoryBtn"), icon: KIND_ICON.memory,
      onSelect: () => addItem(blankItem("memory", t("aiKnowledgeKindMemory"), "")),
    },
    {
      label: t("aiKnowledgeAddSkillBtn"), icon: KIND_ICON.skill,
      onSelect: () => addItem(blankItem("skill", t("aiKnowledgeKindSkill"), "# Skill: Custom Playbook\n1. ")),
    },
    { separator: true },
    { heading: t("aiKnowledgeTemplatesHeading") },
    ...BUILTIN_AGENT_KNOWLEDGE_TEMPLATES.map((tpl) => ({
      label: tpl.name,
      icon: KIND_ICON[tpl.kind],
      onSelect: () => addItem(tpl),
    })),
  ];

  return (
    <section data-testid="ai-knowledge-section" className="flex flex-col gap-3">
      <p className="ed-t-caption m-0">{t("aiKnowledgeSectionDesc")}</p>

      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-[var(--separator)]">
        <Tabs
          label={t("aiKnowledgeSectionTitle")}
          value={tab}
          onChange={(v) => setTab(v as KnowledgeKind)}
          className="!border-b-0"
          items={[
            { value: "rule", label: t("agentTabRules"), count: countOf("rule") },
            { value: "memory", label: t("agentTabMemories"), count: countOf("memory") },
            { value: "skill", label: t("agentTabSkills"), count: countOf("skill") },
          ]}
        />
        <div className="flex items-center gap-2 pb-1.5">
          {showImport && (
            <>
              <Input
                ref={fileInputRef}
                type="file"
                accept=".md,.txt,.mdc,.json"
                data-testid="ai-knowledge-file-input"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <Button
                data-testid="ai-knowledge-import-btn"
                icon={<Upload size={16} style={{ color: "var(--icon-blue)" }} />}
                onClick={() => fileInputRef.current?.click()}
              >
                {t("aiKnowledgeImportFileBtn")}
              </Button>
            </>
          )}
          <MenuButton
            label={t("aiKnowledgeNewBtn")}
            items={newMenu}
            trigger={
              <Button variant="primary" icon={<Plus size={16} />} data-testid="ai-knowledge-new-btn">
                {t("aiKnowledgeNewBtn")}
              </Button>
            }
          />
        </div>
      </div>

      {visible.length === 0 ? (
        <EmptyState
          size="inline"
          icon={KIND_ICON[tab]}
          title={t("aiKnowledgeEmptyTitle")}
          description={t("aiKnowledgeEmptyHint")}
        />
      ) : (
        <div role="listbox" className="flex flex-col">
          {visible.map((item) => {
            const isSkill = item.kind === "skill";
            const isOpen = openId === item.id;
            const dimmedClass = !isSkill && !item.enabled ? "opacity-60" : undefined;
            return (
              <div key={item.id} data-testid={`ai-knowledge-card-${item.id}`}>
                <ListRow
                  density="comfortable"
                  expanded={isOpen}
                  leading={KIND_ICON[item.kind]}
                  label={<span className={dimmedClass}>{item.name}</span>}
                  description={item.description ? <span className={dimmedClass}>{item.description}</span> : undefined}
                  onClick={() => setOpenId(isOpen ? null : item.id)}
                  badges={
                    isSkill ? (
                      <span data-testid={`ai-skill-auto-badge-${item.id}`} title={t("aiSkillAutoBadge")}>
                        <Badge tone="accent" icon="sparkles">{t("aiKnowledgeAutoBadge")}</Badge>
                      </span>
                    ) : item.provenance === "inferred" ? (
                      <span data-testid={`ai-memory-inferred-badge-${item.id}`} title={item.evidence}>
                        <Badge tone="warning">{t("aiKnowledgeInferredBadge")}</Badge>
                      </span>
                    ) : undefined
                  }
                  actions={
                    <>
                      {!isSkill && (
                        <Switch
                          checked={item.enabled}
                          onChange={(next) => updateItem(item.id, { enabled: next })}
                          aria-label={`${t("aiKnowledgeNameLabel")}: ${item.name}`}
                        />
                      )}
                      <IconButton
                        size="sm" icon="trash" variant="destructive"
                        label={t("deleteAction")}
                        onClick={() => removeItem(item.id)}
                      />
                    </>
                  }
                />
                {isOpen && <AgentKnowledgeEditor item={item} onChange={(patch) => updateItem(item.id, patch)} />}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
