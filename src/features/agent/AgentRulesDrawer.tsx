import { useState, type ReactElement } from "react";
import { BookOpen, Brain, Settings as SettingsIcon, Wand2 } from "lucide-react";
import type { AgentKnowledgeItem } from "../../stores/settingsStore";
import { useTranslation } from "../../hooks/useTranslation";
import { Button, Drawer, EmptyState, ListRow, Switch, Tabs } from "../../shared/ds";

type KnowledgeKind = AgentKnowledgeItem["kind"];

interface AgentRulesDrawerProps {
  allRules: AgentKnowledgeItem[];
  attachedRuleIds: string[];
  onClose: () => void;
  onOpenSettings: () => void;
  onPingItem: (item: AgentKnowledgeItem) => void;
  onTogglePin: (item: AgentKnowledgeItem) => void;
}

const KIND_ICON: Record<KnowledgeKind, ReactElement> = {
  rule: <BookOpen size={16} style={{ color: "var(--icon-amber)" }} />,
  memory: <Brain size={16} style={{ color: "var(--icon-purple)" }} />,
  skill: <Wand2 size={16} style={{ color: "var(--icon-purple)" }} />,
};

/** Right-side drawer: browse rules / memories / skills; click a row to @mention it, switch to pin it to the chat. */
export function AgentRulesDrawer({
  allRules,
  attachedRuleIds,
  onClose,
  onOpenSettings,
  onPingItem,
  onTogglePin,
}: AgentRulesDrawerProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<KnowledgeKind>("rule");

  const countOf = (kind: KnowledgeKind) => allRules.filter((r) => r.kind === kind).length;
  const items = allRules.filter((r) => r.kind === tab);

  return (
    <Drawer
      open
      floating
      width={360}
      title={t("agentRulesDrawerHeader")}
      onClose={onClose}
      footer={
        <Button variant="primary" icon={<SettingsIcon size={16} />} onClick={onOpenSettings}>
          {t("agentManageRulesBtn")}
        </Button>
      }
    >
      <div data-testid="agent-rules-drawer" className="flex flex-col gap-3">
        <Tabs
          label={t("agentRulesDrawerHeader")}
          value={tab}
          onChange={(v) => setTab(v as KnowledgeKind)}
          items={[
            { value: "rule", label: t("agentTabRules"), count: countOf("rule") },
            { value: "memory", label: t("agentTabMemories"), count: countOf("memory") },
            { value: "skill", label: t("agentTabSkills"), count: countOf("skill") },
          ]}
        />
        {items.length === 0 ? (
          <EmptyState
            size="inline"
            title={t("agentRulesEmptyTitle")}
            description={t("agentRulesEmptyDesc")}
            actions={
              <Button variant="secondary" onClick={onOpenSettings}>
                {t("agentOpenKnowledgeBtn")}
              </Button>
            }
          />
        ) : (
          <div role="listbox">
            {items.map((item) => (
              <div key={item.id} data-testid={`agent-rule-chip-${item.id}`} onClick={() => onPingItem(item)}>
                <ListRow
                  density="comfortable"
                  leading={KIND_ICON[item.kind]}
                  label={item.name}
                  description={item.description}
                  selected={attachedRuleIds.includes(item.id)}
                  actions={
                    <Switch
                      checked={attachedRuleIds.includes(item.id)}
                      onChange={() => onTogglePin(item)}
                      aria-label={`${t("agentRuleAttachLabel")}: ${item.name}`}
                    />
                  }
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </Drawer>
  );
}
