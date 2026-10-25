import { useEffect } from "react";
import { getEffectiveModels, type Settings } from "../../stores/settingsStore";
import { useTranslation } from "../../hooks/useTranslation";
import { AiModelsHubSection } from "../agent/AiModelsHubSection";
import { AgentKnowledgeSection } from "../agent/AgentKnowledgeSection";
import { McpPrivacySection } from "./McpPrivacySection";
import { SettingsPage } from "./SettingsSection";

export type AiSettingsSection = "models" | "knowledge" | "mcp";

interface AiMcpSettingsTabProps {
  section: AiSettingsSection;
  draft: Settings;
  setDraft: React.Dispatch<React.SetStateAction<Settings>>;
  set: <K extends keyof Settings>(key: K, val: Settings[K]) => void;
  setAi: <K extends keyof Settings["ai"]>(
    key: K,
    val: Settings["ai"][K]
  ) => void;
}

export function AiMcpSettingsTab({
  section,
  draft,
  setDraft,
  set,
  setAi,
}: AiMcpSettingsTabProps) {
  const { t } = useTranslation();

  // Auto-initialize draft.ai.models from legacy settings if empty on mount
  useEffect(() => {
    if (draft.ai.models && draft.ai.models.length > 0) return;
    const effective = getEffectiveModels(draft.ai);
    if (effective.length === 0) return;
    setDraft((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        models: effective,
        default_model_id: prev.ai.default_model_id || effective[0]?.id || null,
        agent_model_id: prev.ai.agent_model_id || effective[0]?.id || null,
      },
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (section === "mcp") {
    return <McpPrivacySection draft={draft} setDraft={setDraft} set={set} setAi={setAi} />;
  }

  if (section === "knowledge") {
    return (
      <SettingsPage title={t("stNavKnowledge")} description={t("stKnowledgeDesc")}>
        <AgentKnowledgeSection draft={draft} setDraft={setDraft} showImport />
      </SettingsPage>
    );
  }

  return (
    <SettingsPage title={t("stNavModels")} description={t("aiModelsHubDesc")}>
      <AiModelsHubSection draft={draft} setDraft={setDraft} setAi={setAi} />
    </SettingsPage>
  );
}
