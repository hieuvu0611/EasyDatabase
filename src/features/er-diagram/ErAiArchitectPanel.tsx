import { useState, useEffect } from "react";
import { useErStore } from "./erStore";
import type { ErDomainRegion } from "./erLayout";
import {
  Alert,
  Badge,
  Button,
  Drawer,
  FormField,
  ListRow,
  SectionLabel,
  Spinner,
  Textarea,
} from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface ErAiArchitectPanelProps {
  onFocusDomainRegion: (region: ErDomainRegion) => void;
  onFocusTable: (tableName: string) => void;
  onFitView: () => void;
}

export function ErAiArchitectPanel({
  onFocusDomainRegion,
  onFocusTable,
  onFitView,
}: ErAiArchitectPanelProps) {
  const { t } = useTranslation();
  const aiPanelOpen = useErStore((s) => s.aiPanelOpen);
  const aiArranging = useErStore((s) => s.aiArranging);
  const aiThinkingSteps = useErStore((s) => s.aiThinkingSteps);
  const aiProvider = useErStore((s) => s.aiProvider);
  const aiError = useErStore((s) => s.aiError);
  const aiCustomPrompt = useErStore((s) => s.aiCustomPrompt);
  const aiPromptHistory = useErStore((s) => s.aiPromptHistory);
  const domainGroups = useErStore((s) => s.domainGroups);
  const domainRegions = useErStore((s) => s.domainRegions);

  const setAiPanelOpen = useErStore((s) => s.setAiPanelOpen);
  const setAiCustomPrompt = useErStore((s) => s.setAiCustomPrompt);
  const arrangeWithAi = useErStore((s) => s.arrangeWithAi);
  const clearDomainGroups = useErStore((s) => s.clearDomainGroups);

  const [localPrompt, setLocalPrompt] = useState(aiCustomPrompt);
  const [showReasoning, setShowReasoning] = useState(true);


  useEffect(() => {
    setLocalPrompt(aiCustomPrompt);
  }, [aiCustomPrompt]);

  if (!aiPanelOpen && !aiArranging) return null;

  const presets = [
    {
      id: "ddd",
      label: t("erAiPresetDddLabel"),
      prompt: t("erAiPresetDddPrompt"),
    },
    {
      id: "flow",
      label: t("erAiPresetFlowLabel"),
      prompt: t("erAiPresetFlowPrompt"),
    },
    {
      id: "hub",
      label: t("erAiPresetHubLabel"),
      prompt: t("erAiPresetHubPrompt"),
    },
    {
      id: "logs",
      label: t("erAiPresetIsolateLogsLabel"),
      prompt: t("erAiPresetIsolateLogsPrompt"),
    },
    {
      id: "compact",
      label: t("erAiPresetCompactLabel"),
      prompt: t("erAiPresetCompactPrompt"),
    },
  ];

  const handleRunPrompt = async (promptToUse?: string) => {
    const targetPrompt =
      promptToUse !== undefined ? promptToUse : localPrompt.trim();
    setLocalPrompt(targetPrompt);
    setAiCustomPrompt(targetPrompt);
    await arrangeWithAi(targetPrompt);
  };

  return (
    <Drawer
      inline
      width={400}
      icon="sparkles"
      title={t("erAiPanelTitle")}
      subtitle={aiProvider && !aiArranging ? aiProvider : undefined}
      onClose={aiArranging ? undefined : () => setAiPanelOpen(false)}
      footerStart={
        domainRegions.length > 0 ? (
          <Button
            icon="refresh"
            onClick={() => {
              clearDomainGroups();
              onFitView();
            }}
            disabled={aiArranging}
          >
            {t("erAiClearDomainsBtn")}
          </Button>
        ) : undefined
      }
      footer={
        <Button
          variant="primary"
          icon="sparkles"
          loading={aiArranging}
          onClick={() => handleRunPrompt()}
          disabled={aiArranging}
        >
          {aiArranging
            ? t("erAiArrangingStatus")
            : localPrompt.trim()
              ? t("erAiPromptRunBtn")
              : t("erAiAutoArrangeBtn")}
        </Button>
      }
    >
      <div className="flex flex-col" style={{ gap: "var(--space-4)" }}>
        <FormField label={t("erAiPromptLabel")}>
          <Textarea
            value={localPrompt}
            onChange={(e) => {
              setLocalPrompt(e.target.value);
              setAiCustomPrompt(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                if (!aiArranging) {
                  handleRunPrompt();
                }
              }
            }}
            disabled={aiArranging}
            rows={3}
            placeholder={t("erAiPromptPlaceholder")}
          />
        </FormField>

        <div className="flex flex-col" style={{ gap: "var(--space-2)" }}>
          <SectionLabel>{t("erAiPresetsLabel")}</SectionLabel>
          <div className="flex flex-wrap" style={{ gap: "var(--space-2)" }}>
            {presets.map((preset) => (
              <Button
                key={preset.id}
                size="sm"
                disabled={aiArranging}
                title={preset.prompt}
                onClick={() => handleRunPrompt(preset.prompt)}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </div>

        {aiPromptHistory.length > 0 ? (
          <div className="flex flex-col" style={{ gap: "var(--space-2)" }}>
            <SectionLabel>{t("erAiRecentPromptsLabel")}</SectionLabel>
            {aiPromptHistory.slice(0, 4).map((hist, idx) => (
              <ListRow
                key={idx}
                role="button"
                leading="history"
                label={hist}
                disabled={aiArranging}
                onClick={() => handleRunPrompt(hist)}
              />
            ))}
          </div>
        ) : null}

        {aiArranging ? (
          <Alert tone="info" title={t("erAiArrangingStatus")} icon="sparkles">
            <Spinner size={14} /> {t("erAiThinkingProgress1")} {t("erAiThinkingProgress2")}
          </Alert>
        ) : (
          <>
            {aiError ? (
              <Alert
                tone="warning"
                title={t("erAiKeyWarningTitle")}
                details={aiError}
                actions={
                  <Button size="sm" onClick={() => handleRunPrompt()}>
                    {t("erAiRetryBtn")}
                  </Button>
                }
              />
            ) : null}

            {aiThinkingSteps.length > 0 ? (
              <div className="flex flex-col" style={{ gap: "var(--space-2)" }}>
                <SectionLabel
                  actions={
                    <Button
                      size="sm"
                      variant="borderless"
                      icon={showReasoning ? "chevron-down" : "chevron-right"}
                      onClick={() => setShowReasoning((v) => !v)}
                    >
                      {t("erAiThinkingBadge")}
                    </Button>
                  }
                >
                  {t("erAiReasoningSection")}
                </SectionLabel>
                {showReasoning
                  ? aiThinkingSteps.map((step, idx) => (
                      <div
                        key={idx}
                        className="ed-t-body"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <b>{idx + 1}.</b> {step}
                      </div>
                    ))
                  : null}
              </div>
            ) : null}

            {domainRegions.length > 0 ? (
              <div className="flex flex-col" style={{ gap: "var(--space-2)" }}>
                <SectionLabel count={domainRegions.length}>
                  {t("erAiDomainsSection")}
                </SectionLabel>
                {domainRegions.map((reg, idx) => {
                  const grp = domainGroups[idx];
                  return (
                    <div key={reg.id}>
                      <ListRow
                        role="button"
                        density="comfortable"
                        leading={
                          <span
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: "var(--radius-pill)",
                              background: reg.color,
                              display: "inline-block",
                            }}
                          />
                        }
                        label={reg.name}
                        description={reg.reason}
                        meta={`${reg.tableCount} ${t("erTablesStat")}`}
                        onClick={() => onFocusDomainRegion(reg)}
                      />
                      {grp && grp.tables.length > 0 ? (
                        <div
                          className="flex flex-wrap"
                          style={{ gap: "var(--space-1)", padding: "var(--space-1) var(--space-3)" }}
                        >
                          {grp.tables.map((tName) => (
                            <Button
                              key={tName}
                              size="sm"
                              variant="borderless"
                              onClick={() => onFocusTable(tName)}
                            >
                              <Badge mono>{tName}</Badge>
                            </Button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </>
        )}
      </div>
    </Drawer>
  );
}
