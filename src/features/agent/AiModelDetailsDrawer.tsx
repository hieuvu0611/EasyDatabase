import { useState } from "react";
import {
  getSuggestedModelsForProfile,
  type AiModelProfile,
} from "../../stores/settingsStore";
import { useTranslation } from "../../hooks/useTranslation";
import {
  Alert,
  Button,
  Drawer,
  FormField,
  Input,
  Select,
  Switch,
  Textarea,
} from "../../shared/ds";
import type { AiModelTestResult } from "./agentTypes";

export type ModelTestResult = AiModelTestResult | { ok: false; message: string };

interface AiModelDetailsDrawerProps {
  profile: AiModelProfile;
  discovered: string[];
  testResult?: ModelTestResult;
  isTesting: boolean;
  isFetching: boolean;
  onChange: (patch: Partial<AiModelProfile>) => void;
  onTest: () => void;
  onFetchModels: () => void;
  onClose: () => void;
}

const PROVIDER_BASE_URL: Record<AiModelProfile["provider"], string> = {
  "claude-api": "https://api.anthropic.com",
  ollama: "http://localhost:11434",
  openai: "https://api.openai.com/v1",
};

function toNumberOrNull(raw: string): number | null {
  const trimmed = raw.trim();
  return trimmed === "" ? null : Number(trimmed);
}

function numberValue(value: number | null | undefined): string {
  return value === undefined || value === null ? "" : String(value);
}

export function AiModelDetailsDrawer({
  profile,
  discovered,
  testResult,
  isTesting,
  isFetching,
  onChange,
  onTest,
  onFetchModels,
  onClose,
}: AiModelDetailsDrawerProps) {
  const { t } = useTranslation();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const suggestions = Array.from(
    new Set([...discovered, ...getSuggestedModelsForProfile(profile)])
  );

  return (
    <Drawer
      title={profile.name || profile.model}
      subtitle={t("stModelDetails")}
      icon="sparkles"
      width={400}
      onClose={onClose}
      footerStart={
        <Button
          variant="secondary"
          icon="refresh"
          loading={isFetching}
          data-testid={`ai-fetch-models-${profile.id}`}
          onClick={onFetchModels}
        >
          {isFetching ? t("aiFetchingModels") : t("aiFetchModelsBtn")}
        </Button>
      }
      footer={
        <Button
          variant="primary"
          icon="play"
          loading={isTesting}
          data-testid={`ai-test-model-${profile.id}`}
          onClick={onTest}
        >
          {isTesting ? t("aiTestingModel") : t("aiTestModelBtn")}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {testResult && (
          <div data-testid={`ai-test-result-${profile.id}`}>
            <Alert tone={testResult.ok ? "success" : "destructive"} compact>
              {testResult.ok
                ? `${t("aiTestSuccessPrefix")} (${"latency_ms" in testResult ? `${testResult.latency_ms}ms` : ""}) ${testResult.message || ("reply_preview" in testResult && testResult.reply_preview) || ("provider_label" in testResult && testResult.provider_label) || ""}`
                : testResult.message}
            </Alert>
          </div>
        )}

        <Switch
          label={t("aiModelEnabledLabel")}
          checked={profile.enabled}
          onChange={(enabled) => onChange({ enabled })}
        />
        <FormField label={t("aiModelNameLabel")}>
          <Input
            value={profile.name}
            placeholder={t("aiModelNamePlaceholder")}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </FormField>
        <FormField label={t("providerLabel")}>
          <Select
            value={profile.provider}
            onChange={(e) => {
              const provider = e.target.value as AiModelProfile["provider"];
              onChange({ provider, base_url: PROVIDER_BASE_URL[provider] });
            }}
            options={[
              { value: "openai", label: t("providerOpenAi") },
              { value: "claude-api", label: t("providerClaude") },
              { value: "ollama", label: t("providerOllama") },
            ]}
          />
        </FormField>
        <FormField label={t("aiModelIdLabel")} hint={t("aiCustomModelHint")}>
          <Input
            mono
            list={`model-suggestions-${profile.id}`}
            value={profile.model}
            placeholder={t("aiModelIdPlaceholder")}
            onChange={(e) => onChange({ model: e.target.value })}
          />
        </FormField>
        <datalist id={`model-suggestions-${profile.id}`}>
          {suggestions.map((slug) => (
            <option key={slug} value={slug} />
          ))}
        </datalist>
        {profile.provider !== "ollama" && (
          <FormField label={t("apiKeyLabel")}>
            <Input
              mono
              type="password"
              value={profile.api_key}
              placeholder={profile.provider === "claude-api" ? "sk-ant-..." : "sk-..."}
              onChange={(e) => onChange({ api_key: e.target.value })}
            />
          </FormField>
        )}
        {(profile.provider === "openai" || profile.provider === "ollama") && (
          <FormField label={t("baseUrlLabel")}>
            <Input
              mono
              value={profile.base_url}
              onChange={(e) => onChange({ base_url: e.target.value })}
            />
          </FormField>
        )}

        <Button
          variant="borderless"
          icon={advancedOpen ? "chevron-down" : "chevron-right"}
          data-testid={`ai-advanced-toggle-${profile.id}`}
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          {t("aiAdvancedConfigToggle")}
        </Button>
        {advancedOpen && (
          <div
            data-testid={`ai-advanced-panel-${profile.id}`}
            className="flex flex-col gap-4"
          >
            <FormField label={t("aiTemperatureLabel")}>
              <Input
                mono
                type="number"
                step="0.1"
                min="0"
                max="2"
                value={numberValue(profile.temperature)}
                placeholder={t("aiReasoningDefault")}
                onChange={(e) => onChange({ temperature: toNumberOrNull(e.target.value) })}
              />
            </FormField>
            <FormField label={t("aiMaxTokensLabel")}>
              <Input
                mono
                type="number"
                step="256"
                min="128"
                value={numberValue(profile.max_tokens)}
                placeholder="4096"
                onChange={(e) => onChange({ max_tokens: toNumberOrNull(e.target.value) })}
              />
            </FormField>
            <FormField label={t("aiReasoningEffortLabel")}>
              <Select
                value={profile.reasoning_effort ?? ""}
                onChange={(e) => {
                  const val = e.target.value;
                  onChange({
                    reasoning_effort: val ? (val as "low" | "medium" | "high") : null,
                  });
                }}
                options={[
                  { value: "", label: t("aiReasoningDefault") },
                  { value: "low", label: t("aiReasoningLow") },
                  { value: "medium", label: t("aiReasoningMedium") },
                  { value: "high", label: t("aiReasoningHigh") },
                ]}
              />
            </FormField>
            <Switch
              label={t("aiNativeToolsLabel")}
              description={t("aiNativeToolsDesc")}
              checked={profile.native_tools === true}
              onChange={(v) => onChange({ native_tools: v ? true : null })}
            />
            <FormField label={t("aiModelSystemPromptOverrideLabel")}>
              <Textarea
                rows={3}
                value={profile.system_prompt_override ?? ""}
                placeholder={t("aiModelSystemPromptOverridePlaceholder")}
                onChange={(e) => onChange({ system_prompt_override: e.target.value || null })}
              />
            </FormField>
          </div>
        )}
      </div>
    </Drawer>
  );
}
