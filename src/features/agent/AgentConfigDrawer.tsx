import { useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { Button, Drawer, FormField, Textarea } from "../../shared/ds";

interface AgentConfigDrawerProps {
  value: string;
  onSave: (next: string) => Promise<void>;
  onOpenSettings: () => void;
  onClose: () => void;
}

/** Custom instructions only; context toggles live on the composer chips. */
export function AgentConfigDrawer({ value, onSave, onOpenSettings, onClose }: AgentConfigDrawerProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);

  return (
    <Drawer
      open floating width={360} title={t("agentCustomInstructionsHeader")} onClose={onClose}
      footerStart={
        <Button variant="borderless" icon="settings" onClick={onOpenSettings}>
          {t("agentOpenSettingsBtn")}
        </Button>
      }
      footer={
        <Button variant="primary" onClick={() => void onSave(draft)}>
          {t("agentSaveConfigBtn")}
        </Button>
      }
    >
      <div data-testid="agent-config-drawer">
        <FormField label={t("agentCustomInstructionsHeader")}>
          <Textarea
            rows={8} value={draft} onChange={(e) => setDraft(e.target.value)}
            placeholder={t("aiAgentSystemPromptPlaceholder")}
          />
        </FormField>
      </div>
    </Drawer>
  );
}
