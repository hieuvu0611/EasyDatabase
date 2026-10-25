import type { Settings } from "../../stores/settingsStore";
import { Alert, Switch } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { SettingsGroup, SettingsPage } from "./SettingsSection";

export { AuditSettingsTab } from "./AuditLogTab";

interface SecuritySettingsTabProps {
  draft: Settings;
  setSecurity: <K extends keyof Settings["security"]>(
    key: K,
    val: Settings["security"][K]
  ) => void;
}

export function SecuritySettingsTab({
  draft,
  setSecurity,
}: SecuritySettingsTabProps) {
  const { t } = useTranslation();

  return (
    <SettingsPage title={t("securitySettingsTab")} description={t("stSecurityDesc")}>
      <SettingsGroup title={t("stCredentials")}>
        <Switch
          label={t("useSystemKeyringLabel")}
          description={t("useSystemKeyringDesc")}
          checked={draft.security.use_keyring}
          onChange={(v) => setSecurity("use_keyring", v)}
        />
      </SettingsGroup>
      <SettingsGroup title={t("masterPasswordLabel")}>
        <Alert tone="info" title={t("comingSoonBadge")}>
          {t("masterPasswordDesc")}
        </Alert>
      </SettingsGroup>
    </SettingsPage>
  );
}
