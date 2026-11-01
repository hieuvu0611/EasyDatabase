import { useTranslation } from "../../hooks/useTranslation";
import { Alert } from "../../shared/ds";

export function CredentialMigrationAlert({ deferred }: { deferred: boolean }) {
  const { t } = useTranslation();
  if (!deferred) return null;
  return <Alert tone="warning" compact title={t("credentialMigrationDeferredTitle")}>{t("credentialMigrationDeferredDesc")}</Alert>;
}
