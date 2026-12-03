import { useEffect, useState } from "react";
import { Alert, Checkbox, ConfirmDialog } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

export interface DmlSafetyDialogProps {
  isOpen: boolean;
  isProd: boolean;
  actionType: string;
  targetName?: string;
  onConfirm: (dontWarnAgain: boolean) => void;
  onCancel: () => void;
}

/** L3 confirmation (L4 type-to-confirm on production) for UPDATE/DELETE without WHERE. */
export function DmlSafetyDialog({ isOpen, isProd, actionType, targetName, onConfirm, onCancel }: DmlSafetyDialogProps) {
  const { t } = useTranslation();
  const [dontWarnAgain, setDontWarnAgain] = useState(false);

  useEffect(() => {
    if (isOpen) setDontWarnAgain(false);
  }, [isOpen]);

  const titleKey = isProd ? "sqlDmlTitleProd" : "sqlDmlTitle";
  return (
    <ConfirmDialog
      open={isOpen}
      tone={isProd ? "destructive" : "warning"}
      variant="destructive-primary"
      title={t(titleKey).replace("{action}", actionType)}
      confirmLabel={t("sqlDmlConfirm")}
      cancelLabel={t("sqlDmlCancel")}
      confirmText={isProd ? (targetName?.trim() || actionType) : undefined}
      onConfirm={() => onConfirm(isProd ? false : dontWarnAgain)}
      onCancel={onCancel}
    >
      <p>{t("sqlDmlBody")}</p>
      {isProd ? <Alert tone="destructive" compact>{t("sqlDmlProdAlert")}</Alert> : null}
      {!isProd ? (
        <Checkbox
          checked={dontWarnAgain}
          onChange={(e) => setDontWarnAgain(e.target.checked)}
          label={t("sqlDmlDontWarn")}
        />
      ) : null}
    </ConfirmDialog>
  );
}
