import type { Settings } from "../../stores/settingsStore";
import { Alert } from "../../shared/ds";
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

export function SecuritySettingsTab(_props: SecuritySettingsTabProps) {
  const { t } = useTranslation();

  return (
    <SettingsPage title={t("securitySettingsTab")} description={t("stSecurityDesc")}>
      <SettingsGroup title={t("stCredentials")}>
        <Alert tone="info" title={t("useSystemKeyringLabel")}>
          {t("useSystemKeyringDesc")}
        </Alert>
      </SettingsGroup>
      <SettingsGroup title={t("masterPasswordLabel")}>
        <Alert tone="info" title={t("comingSoonBadge")}>
          {t("masterPasswordDesc")}
        </Alert>
      </SettingsGroup>
    </SettingsPage>
  );
}
