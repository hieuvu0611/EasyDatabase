import { useState } from "react";
import {
  CURSOR_MODEL_PRESETS,
  getEffectiveModels,
  isModelProfileReady,
  type AiModelProfile,
  type Settings,
} from "../../stores/settingsStore";
import { useTranslation } from "../../hooks/useTranslation";
import {
  Badge,
  EmptyState,
  FormField,
  ListRow,
  MenuButton,
  SectionLabel,
  Select,
  Switch,
  Textarea,
  type MenuEntry,
} from "../../shared/ds";
import { fetchProviderModels, testAiModelProfile } from "./agentApi";
import { AddModelPopover } from "./AddModelPopover";
import { AiModelDetailsDrawer, type ModelTestResult } from "./AiModelDetailsDrawer";

interface AiModelsHubSectionProps {
  draft: Settings;
  setDraft: React.Dispatch<React.SetStateAction<Settings>>;
  setAi: <K extends keyof Settings["ai"]>(
    key: K,
    val: Settings["ai"][K]
  ) => void;
}

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function AiModelsHubSection({
  draft,
  setDraft,
  setAi,
}: AiModelsHubSectionProps) {
  const { t } = useTranslation();
  const models = draft.ai.models ?? [];
  const effectiveModels = getEffectiveModels(draft.ai);
  const enabledModels = effectiveModels.filter((m) => m.enabled);

  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [discovered, setDiscovered] = useState<Record<string, string[]>>({});
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ModelTestResult>>({});

  const addModelProfile = (preset?: (typeof CURSOR_MODEL_PRESETS)[number]) => {
    const baseId = preset ? preset.idPrefix : "custom-model";
    setDraft((prev) => {
      const current = prev.ai.models ?? [];
      const id = current.some((m) => m.id === baseId)
        ? `${baseId}-${Math.random().toString(36).slice(2, 6)}`
        : baseId;
      const profile: AiModelProfile = {
        id,
        name: preset ? preset.name : `${t("modelLabel")} ${current.length + 1}`,
        provider: preset ? preset.provider : "openai",
        model: preset ? preset.model : "gpt-4.1",
        api_key: "",
        base_url: preset ? preset.base_url : DEFAULT_BASE_URL,
        enabled: true,
        temperature: null,
        max_tokens: null,
        reasoning_effort: null,
        system_prompt_override: null,
      };
      return {
        ...prev,
        ai: {
          ...prev.ai,
          models: [...current, profile],
          default_model_id: prev.ai.default_model_id || id,
          agent_model_id: prev.ai.agent_model_id || id,
        },
      };
    });
  };

  const updateModelProfile = (id: string, patch: Partial<AiModelProfile>) =>
    setDraft((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        models: (prev.ai.models ?? []).map((m) =>
          m.id === id ? { ...m, ...patch } : m
        ),
      },
    }));

  const removeModelProfile = (id: string) => {
    setDraft((prev) => {
      const next = (prev.ai.models ?? []).filter((m) => m.id !== id);
      const fallbackId = next.find((m) => m.enabled)?.id ?? next[0]?.id ?? null;
      const keepOrFallback = (current?: string | null) =>
        current === id ? fallbackId : current;
      return {
        ...prev,
        ai: {
          ...prev.ai,
          models: next,
          default_model_id: keepOrFallback(prev.ai.default_model_id),
          agent_model_id: keepOrFallback(prev.ai.agent_model_id),
        },
      };
    });
    setDeletingId(null);
    setDetailsId((current) => (current === id ? null : current));
  };

  const handleFetchModels = async (profile: AiModelProfile) => {
    setFetchingId(profile.id);
    try {
      const list = await fetchProviderModels({
        provider: profile.provider,
        baseUrl: profile.base_url,
        apiKey: profile.api_key,
        profileId: profile.id,
      });
      if (Array.isArray(list) && list.length > 0) {
        setDiscovered((prev) => ({ ...prev, [profile.id]: list }));
      }
    } catch (e) {
      setTestResults((prev) => ({
        ...prev,
        [profile.id]: { ok: false, message: errorMessage(e) },
      }));
    } finally {
      setFetchingId(null);
    }
  };

  const handleTestModel = async (profile: AiModelProfile) => {
    setTestingId(profile.id);
    try {
      const res = await testAiModelProfile(profile);
      setTestResults((prev) => ({ ...prev, [profile.id]: res }));
    } catch (e) {
      setTestResults((prev) => ({
        ...prev,
        [profile.id]: { ok: false, message: errorMessage(e) },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const modelOptions = enabledModels.map((m) => ({
    value: m.id,
    label: `${m.name} (${m.model})`,
  }));

  const menuFor = (profile: AiModelProfile): MenuEntry[] => [
    { label: t("stEditDetails"), icon: "pencil", onSelect: () => setDetailsId(profile.id) },
    { label: t("aiSetDefaultTaskBtn"), icon: "sparkles", onSelect: () => setAi("default_model_id", profile.id) },
    { label: t("aiSetDefaultAgentBtn"), icon: "bot", onSelect: () => setAi("agent_model_id", profile.id) },
    { separator: true },
    { label: t("aiDeleteModelTooltip"), icon: "trash", danger: true, onSelect: () => setDeletingId(profile.id) },
  ];

  const detailsProfile = models.find((m) => m.id === detailsId);

  return (
    <div data-testid="ai-models-hub-section" className="flex flex-col gap-6">
      {effectiveModels.length > 0 && (
        <section className="flex flex-col gap-3">
          <SectionLabel>{t("stDefaultsGroup")}</SectionLabel>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label={t("aiDefaultTaskModelLabel")}>
              <Select
                data-testid="ai-default-task-model-select"
                value={draft.ai.default_model_id ?? effectiveModels[0]?.id ?? ""}
                onChange={(e) => setAi("default_model_id", e.target.value)}
                options={modelOptions}
              />
            </FormField>
            <FormField label={t("aiDefaultAgentModelLabel")}>
              <Select
                data-testid="ai-default-agent-model-select"
                value={
                  draft.ai.agent_model_id ??
                  draft.ai.default_model_id ??
                  effectiveModels[0]?.id ??
                  ""
                }
                onChange={(e) => setAi("agent_model_id", e.target.value)}
                options={modelOptions}
              />
            </FormField>
          </div>
        </section>
      )}

      <section className="flex flex-col gap-2">
        <SectionLabel count={models.length} actions={<AddModelPopover onAdd={addModelProfile} />}>
          {t("stModelsGroup")}
        </SectionLabel>
        {models.length === 0 ? (
          <EmptyState
            size="inline"
            icon="sparkles"
            title={t("aiNoModelsConfigured")}
          />
        ) : (
          <div role="listbox" aria-label={t("stModelsGroup")} className="flex flex-col gap-1">
            {models.map((profile) => {
              const isLocal = profile.provider === "ollama";
              const isReady = isLocal || isModelProfileReady(profile, draft.ai);
              return (
                <div key={profile.id} data-testid={`ai-model-card-${profile.id}`}>
                  <ListRow
                    density="comfortable"
                    selected={detailsId === profile.id}
                    label={profile.name || profile.model}
                    description={`${profile.provider}, ${profile.model}`}
                    badges={
                      <>
                        {draft.ai.default_model_id === profile.id && (
                          <Badge tone="accent">{t("stDefaultTaskBadge")}</Badge>
                        )}
                        {draft.ai.agent_model_id === profile.id && (
                          <Badge tone="accent">{t("stDefaultAgentBadge")}</Badge>
                        )}
                        <Badge tone={isReady ? "success" : "warning"} dot>
                          {isLocal
                            ? t("aiLocalEndpointBadge")
                            : isReady
                              ? t("stModelReady")
                              : t("aiKeyMissingBadge")}
                        </Badge>
                      </>
                    }
                    meta={
                      <span onClick={(e) => e.stopPropagation()}>
                        <Switch
                          aria-label={t("aiModelEnabledLabel")}
                          checked={profile.enabled}
                          onChange={(enabled) => updateModelProfile(profile.id, { enabled })}
                        />
                      </span>
                    }
                    actions={<MenuButton items={menuFor(profile)} label={t("stModelActions")} />}
                    contextMenu={menuFor(profile)}
                    confirm={
                      deletingId === profile.id
                        ? {
                            message: t("stConfirmDeleteModel"),
                            confirmLabel: t("stDelete"),
                            onConfirm: () => removeModelProfile(profile.id),
                            onCancel: () => setDeletingId(null),
                          }
                        : undefined
                    }
                    onClick={() => setDetailsId(profile.id)}
                  />
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section data-testid="ai-agent-config-section" className="flex flex-col gap-3">
        <SectionLabel>{t("aiAgentConfigSection")}</SectionLabel>
        <FormField
          label={t("aiAgentSystemPromptLabel")}
          hint={t("aiAgentSystemPromptDesc")}
        >
          <Textarea
            data-testid="ai-agent-system-prompt-input"
            rows={4}
            value={draft.ai.agent_system_prompt ?? ""}
            onChange={(e) => setAi("agent_system_prompt", e.target.value)}
            placeholder={t("aiAgentSystemPromptPlaceholder")}
          />
        </FormField>
      </section>

      {detailsProfile && (
        <AiModelDetailsDrawer
          profile={detailsProfile}
          discovered={discovered[detailsProfile.id] ?? []}
          testResult={testResults[detailsProfile.id]}
          isTesting={testingId === detailsProfile.id}
          isFetching={fetchingId === detailsProfile.id}
          onChange={(patch) => updateModelProfile(detailsProfile.id, patch)}
          onTest={() => void handleTestModel(detailsProfile)}
          onFetchModels={() => void handleFetchModels(detailsProfile)}
          onClose={() => setDetailsId(null)}
        />
      )}
    </div>
  );
}
