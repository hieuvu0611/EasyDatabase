import { ConfirmDialog } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface Props {
  namespace: string;
  versionName: string;
  isProduction: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** L3 confirmation for an overwriting restore; production escalates to L4 (type the namespace). */
export function RestoreConfirmBar({ namespace, versionName, isProduction, onConfirm, onCancel }: Props) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open
      title={`${t("restoreConfirmTitle")} “${versionName}”`}
      confirmLabel={t("confirmRestoreBtn")}
      confirmIcon="upload"
      variant="destructive-primary"
      confirmText={isProduction ? namespace : undefined}
      impact={[{ label: t("operationTarget"), value: namespace, tone: "destructive" }]}
      alert={{ body: t("restoreConfirmDesc") }}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
