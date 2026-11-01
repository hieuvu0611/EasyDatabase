import { useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { Button } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import type { BackupJob } from "../../stores/backupStore";
import { cancelDatabaseBackup, cancelDatabaseRestore } from "./backupApi";
import { cancelS3Transfer } from "../cloud/s3Api";

export function BackupCancelAction({ job }: { job: BackupJob }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [requested, setRequested] = useState(false);
  const isRestore = job.type === "restore";
  const isTransfer = job.type === "upload" || job.type === "download";

  if (job.status !== "running") return null;

  const cancel = async () => {
    setRequested(true);
    try {
      await (isTransfer ? cancelS3Transfer(job.id) : isRestore ? cancelDatabaseRestore(job.id) : cancelDatabaseBackup(job.id));
    } catch (error) {
      setRequested(false);
      toast(`${t(isTransfer ? "transferCancelFailed" : isRestore ? "restoreCancelFailed" : "backupCancelFailed")}: ${error}`, "error");
    }
  };

  return (
    <div className="flex flex-col items-start gap-1">
      <Button size="sm" variant="borderless" icon="stop" onClick={cancel} disabled={requested}>
        {t(isTransfer ? "transferCancelButton" : isRestore ? "restoreCancelButton" : "backupCancelButton")}
      </Button>
      {isRestore && <span className="ed-t-caption text-[var(--text-secondary)]">{t("restoreCancelRisk")}</span>}
      {requested && <span className="ed-t-caption text-[var(--text-secondary)]">{t(isTransfer ? "transferCancelling" : isRestore ? "restoreCancelling" : "backupCancelling")}</span>}
    </div>
  );
}
