import { useBackupStore, BackupJob } from "../../stores/backupStore";
import { useState, useEffect } from "react";
import { IconButton, JobRow } from "../../shared/ds";
import { BackupJobsModal } from "./BackupJobsModal";
import { useTranslation } from "../../hooks/useTranslation";
import { ExportJobDetails } from "../export/ExportJobDetails";
import { JOB_TYPE_LABEL, hasPercentProgress, jobTitleKey, jobType, jobWarningKey } from "./jobMeta";
import { BackupCancelAction } from "./BackupCancelAction";

const AUTO_HIDE_MS = 5000;

const fileNameOf = (path?: string) => (path ? path.split(/[/\\]/).pop() || path : "");

/** Floating toast for the newest job; shares the job store with the jobs drawer it opens. */
export function BackupProgressWidget() {
  const { t } = useTranslation();
  const jobs = useBackupStore((s) => s.jobs);

  const [showManager, setShowManager] = useState(false);
  const [visible, setVisible] = useState(false);
  const [latestJob, setLatestJob] = useState<BackupJob | null>(null);

  // Auto-show/hide widget based on active jobs or recently completed/failed jobs
  useEffect(() => {
    if (jobs.length === 0) {
      setVisible(false);
      return;
    }

    const runningJobs = jobs.filter((j) => j.status === "running");
    // Prefer currently running job, otherwise the latest job
    const active = runningJobs[0] || jobs[0];
    setLatestJob(active);

    if (runningJobs.length > 0) {
      setVisible(true);
    } else if (active.status !== "running") {
      setVisible(true);
      if (active.status !== "failed") {
        const timer = setTimeout(() => {
          setVisible(false);
        }, AUTO_HIDE_MS);
        return () => clearTimeout(timer);
      }
    }
  }, [jobs]);

  if (!visible || !latestJob) return null;

  const filePath = latestJob.filePath || latestJob.outputPath;
  const kind = jobType(latestJob);
  const warning = jobWarningKey(latestJob);

  return (
    <>
      <div
        className="fixed bottom-10 right-4 w-[340px] flex flex-col gap-1 p-3 rounded-[var(--radius-surface-compact)] bg-[var(--surface-elevated)] border border-[var(--separator)] shadow-[var(--shadow-popover)]"
        style={{ zIndex: "var(--z-toast)" as unknown as number }}
      >
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1">
            <JobRow
              title={<span title={filePath}>{fileNameOf(filePath)}</span>}
              subtitle={`${t(JOB_TYPE_LABEL[kind])}, ${t(jobTitleKey(latestJob))}`}
              status={latestJob.status === "completed" ? "done" : latestJob.status}
              icon={kind === "restore" || kind === "download" ? "upload" : "download"}
              progress={hasPercentProgress(latestJob) ? Math.min(100, Math.max(0, latestJob.progress)) : undefined}
              error={warning ? [t(warning), latestJob.error].filter(Boolean).join(" ") : latestJob.error}
            />
          </div>
          <IconButton icon="external" label={t("openTasksManager")} onClick={() => setShowManager(true)} />
          <IconButton icon="x" label={t("dismiss")} onClick={() => setVisible(false)} />
        </div>
        {kind === "export" && <ExportJobDetails job={latestJob} />}
        {kind === "backup" && latestJob.status === "running" && (latestJob.table || latestJob.rows !== undefined) && (
          <span className="ed-t-caption truncate font-mono text-[var(--text-secondary)]">
            {t("backupProgressRows").replace("{count}", (latestJob.rows ?? 0).toLocaleString())}
            {latestJob.table ? `, ${latestJob.table}` : ""}
          </span>
        )}
        {(kind === "backup" || kind === "restore" || kind === "upload" || kind === "download") && <BackupCancelAction key={latestJob.id} job={latestJob} />}
      </div>

      {showManager && <BackupJobsModal onClose={() => setShowManager(false)} />}
    </>
  );
}
