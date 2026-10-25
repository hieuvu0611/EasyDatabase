import { Alert, Button } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import type { BackupJob } from "../../stores/backupStore";
import { cancelExport } from "./exportApi";

interface Props {
  job: BackupJob;
}

/** Row count, current table, skipped-field warning and cancel action for an export job. */
export function ExportJobDetails({ job }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const isRunning = job.status === "running";

  const handleCancel = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await cancelExport(job.id);
    } catch (err) {
      toast(`${t("exportCancelFailed")}: ${err}`, "error");
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="ed-t-caption truncate font-mono text-[var(--text-secondary)]">
          {t("exportRowsCount").replace("{count}", (job.rows ?? 0).toLocaleString())}
          {isRunning && job.table ? `, ${job.table}` : ""}
        </span>
        {isRunning && (
          <Button size="sm" variant="borderless" icon="stop" onClick={handleCancel}>
            {t("exportCancelBtn")}
          </Button>
        )}
      </div>
      {job.droppedFields ? (
        <Alert tone="warning" compact>
          {t("exportDroppedFieldsWarning").replace("{count}", job.droppedFields.toLocaleString())}
        </Alert>
      ) : null}
    </div>
  );
}
