import { useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { Button } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import type { BackupJob } from "../../stores/backupStore";
import { cancelDatabaseBackup } from "./backupApi";

export function BackupCancelAction({ job }: { job: BackupJob }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [requested, setRequested] = useState(false);

  if (job.status !== "running") return null;

  const cancel = async () => {
    setRequested(true);
    try {
      await cancelDatabaseBackup(job.id);
    } catch (error) {
      setRequested(false);
      toast(`${t("backupCancelFailed")}: ${error}`, "error");
    }
  };

  return (
    <div className="flex flex-col items-start gap-1">
      <Button size="sm" variant="borderless" icon="stop" onClick={cancel} disabled={requested}>
        {t("backupCancelButton")}
      </Button>
      {requested && <span className="ed-t-caption text-[var(--text-secondary)]">{t("backupCancelling")}</span>}
    </div>
  );
}
