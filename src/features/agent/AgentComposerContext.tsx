import { AtSign, Database, FileCode2, Wand2 } from "lucide-react";
import type { AgentKnowledgeItem } from "../../stores/settingsStore";
import type { AgentContextSnapshot } from "./agentContextStore";
import { useTranslation } from "../../hooks/useTranslation";
import { Badge, Button, IconButton, PopoverButton, Switch } from "../../shared/ds";

interface AgentComposerContextProps {
  connName: string | null;
  activeTabLabel: string | null;
  includeSchemaContext: boolean;
  includeActiveTabContext: boolean;
  explicitAttachedItems: AgentKnowledgeItem[];
  sharedContext: AgentContextSnapshot[];
  onRemoveShared: (id: string) => void;
  onToggleMentionPicker: () => void;
  onToggleSchema: (next: boolean) => void;
  onToggleActiveTab: (next: boolean) => void;
  onRemoveAttachedRule: (id: string) => void;
}

/** Composer toolbar: "Context (N)" popover with the toggles + @ button + attached rule/skill tags. */
export function AgentComposerContext({
  connName,
  activeTabLabel,
  includeSchemaContext,
  includeActiveTabContext,
  explicitAttachedItems,
  sharedContext,
  onRemoveShared,
  onToggleMentionPicker,
  onToggleSchema,
  onToggleActiveTab,
  onRemoveAttachedRule,
}: AgentComposerContextProps) {
  const { t } = useTranslation();
  const count =
    (includeSchemaContext && connName ? 1 : 0) +
    (includeActiveTabContext && activeTabLabel ? 1 : 0) +
    explicitAttachedItems.length +
    sharedContext.length;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <PopoverButton
        title={t("agentContextPopoverTitle")}
        width={300}
        trigger={
          <Button size="sm" variant="secondary" icon={<Database size={15} style={{ color: "var(--icon-blue)" }} />} data-testid="agent-context-btn">
            {`${t("agentContextBtn")} (${count})`}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <div data-testid="agent-context-schema-pill">
            <Switch
              checked={includeSchemaContext && Boolean(connName)}
              disabled={!connName}
              onChange={onToggleSchema}
              label={t("agentIncludeSchemaToggle")}
              description={connName ?? t("agentContextNoConnPill")}
            />
          </div>
          {activeTabLabel && (
            <div data-testid="agent-context-tab-pill">
              <Switch
                checked={includeActiveTabContext}
                onChange={onToggleActiveTab}
                label={t("agentIncludeTabToggle")}
                description={activeTabLabel}
              />
            </div>
          )}
          {explicitAttachedItems.length === 0 && (
            <p className="ed-t-caption m-0">{t("agentContextNoRules")}</p>
          )}
        </div>
      </PopoverButton>

      <IconButton
        icon={<AtSign size={15} style={{ color: "var(--icon-teal)" }} />}
        label={t("agentMentionBtnLabel")}
        data-testid="agent-add-context-btn"
        onClick={onToggleMentionPicker}
      />

      {sharedContext.map((snap) => (
        <span key={snap.id} data-testid={`agent-shared-pill-${snap.kind}`} className="inline-flex items-center gap-0.5" title={t("agentSharedContextTip")}>
          <Badge tone="success" icon={<Database size={14} style={{ color: "var(--icon-green)" }} />}>{snap.title}</Badge>
          <IconButton
            size="sm"
            icon="x"
            label={`${t("agentRemoveContextTooltip")}: ${snap.title}`}
            onClick={() => onRemoveShared(snap.id)}
          />
        </span>
      ))}

      {explicitAttachedItems.map((item) => (
        <span key={item.id} data-testid={`agent-attached-pill-${item.id}`} className="inline-flex items-center gap-0.5">
          <Badge tone="accent" icon={item.kind === "skill" ? <Wand2 size={14} style={{ color: "var(--icon-purple)" }} /> : <FileCode2 size={14} style={{ color: "var(--icon-teal)" }} />}>
            {`@${item.name}`}
          </Badge>
          <IconButton
            size="sm"
            icon="x"
            label={`${t("agentRemoveContextTooltip")}: ${item.name}`}
            onClick={() => onRemoveAttachedRule(item.id)}
          />
        </span>
      ))}
    </div>
  );
}
