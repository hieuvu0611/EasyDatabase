import { useTranslation } from "../../hooks/useTranslation";
import type { AgentKnowledgeItem } from "../../stores/settingsStore";
import { Checkbox, FormField, Input, Select, Textarea } from "../../shared/ds";

const DB_ENGINES = ["postgres", "mysql", "mongodb", "redis"] as const;

interface AgentKnowledgeEditorProps {
  item: AgentKnowledgeItem;
  onChange: (patch: Partial<AgentKnowledgeItem>) => void;
}

/** Inline editor for one rule / memory / skill (shown under its ListRow). */
export function AgentKnowledgeEditor({ item, onChange }: AgentKnowledgeEditorProps) {
  const { t } = useTranslation();
  const isSkill = item.kind === "skill";

  const toggleEngine = (engine: string) => {
    const next = item.db_engines.includes(engine)
      ? item.db_engines.filter((e) => e !== engine)
      : [...item.db_engines, engine];
    onChange({ db_engines: next });
  };

  const changeKind = (nextKind: AgentKnowledgeItem["kind"]) =>
    onChange({
      kind: nextKind,
      scope: nextKind === "skill" ? "auto" : item.scope === "auto" ? "always" : item.scope,
    });

  const scopeOptions = isSkill
    ? [
        { value: "auto", label: t("aiKnowledgeScopeAuto") },
        { value: "manual", label: t("aiKnowledgeScopeManual") },
      ]
    : [
        { value: "always", label: t("aiKnowledgeScopeAlways") },
        { value: "manual", label: t("aiKnowledgeScopeManual") },
        { value: "db-engine", label: t("aiKnowledgeScopeEngine") },
        { value: "connection", label: t("aiKnowledgeScopeConn") },
      ];
  const scopeValue = isSkill
    ? item.scope === "manual" ? "manual" : "auto"
    : item.scope === "auto" ? "always" : item.scope;

  return (
    <div className="flex flex-col gap-3 px-3 py-3">
      <FormField label={t("aiKnowledgeNameLabel")}>
        <Input
          data-testid={`ai-knowledge-name-input-${item.id}`}
          value={item.name}
          placeholder={t("aiKnowledgeNamePlaceholder")}
          onChange={(e) => onChange({ name: e.target.value })}
        />
      </FormField>
      <FormField label={t("aiKnowledgeDescLabel")}>
        <Input
          data-testid={`ai-knowledge-desc-input-${item.id}`}
          value={item.description ?? ""}
          placeholder={t("aiKnowledgeDescPlaceholder")}
          onChange={(e) => onChange({ description: e.target.value })}
        />
      </FormField>
      <div className="flex flex-wrap gap-3">
        <div className="flex-1 min-w-[160px]">
          <FormField label={t("aiKnowledgeKindLabel")}>
            <Select
              value={item.kind}
              options={[
                { value: "rule", label: t("aiKnowledgeKindRule") },
                { value: "memory", label: t("aiKnowledgeKindMemory") },
                { value: "skill", label: t("aiKnowledgeKindSkill") },
              ]}
              onChange={(e) => changeKind(e.target.value as AgentKnowledgeItem["kind"])}
            />
          </FormField>
        </div>
        <div className="flex-1 min-w-[160px]">
          <FormField label={t("aiKnowledgeScopeLabel")}>
            <Select
              value={scopeValue}
              options={scopeOptions}
              onChange={(e) => onChange({ scope: e.target.value as AgentKnowledgeItem["scope"] })}
            />
          </FormField>
        </div>
      </div>
      {!isSkill && item.scope === "db-engine" && (
        <FormField label={t("aiKnowledgeEnginesLabel")}>
          <div className="flex flex-wrap gap-3">
            {DB_ENGINES.map((eng) => (
              <Checkbox
                key={eng}
                label={eng}
                checked={item.db_engines.includes(eng)}
                onChange={() => toggleEngine(eng)}
              />
            ))}
          </div>
        </FormField>
      )}
      <FormField label={t("aiKnowledgeContentLabel")}>
        <Textarea
          mono
          rows={6}
          value={item.content}
          placeholder={t("aiKnowledgeContentPlaceholder")}
          onChange={(e) => onChange({ content: e.target.value })}
        />
      </FormField>
    </div>
  );
}
