import { useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Button, Drawer, EmptyState, JobRow, Tabs } from "../../shared/ds";
import { useBackupStore, type BackupJob } from "../../stores/backupStore";
import { useTranslation } from "../../hooks/useTranslation";
import { ExportJobDetails } from "../export/ExportJobDetails";
import { JOB_SCOPE_CONN_LABEL, JOB_TYPE_LABEL, hasPercentProgress, jobType, jobWarningKey } from "./jobMeta";
import { BackupCancelAction } from "./BackupCancelAction";

interface Props {
  onClose: () => void;
}

type JobTab = "running" | "done" | "failed";

const DRAWER_WIDTH = 400;
/** The ds Drawer is absolutely positioned; this host pins it to the window without blocking clicks elsewhere. */
const HOST_STYLE: CSSProperties = { position: "fixed", inset: 0, pointerEvents: "none", zIndex: "var(--z-inspector)" as unknown as number };

const tabOf = (job: BackupJob): JobTab =>
  job.status === "running" ? "running" : job.status === "completed" ? "done" : "failed";

const fileNameOf = (path?: string) => (path ? path.split(/[/\\]/).pop() || path : "");

/** Right-hand drawer listing backup / restore / export / transfer jobs, grouped by state. */
export function BackupJobsModal({ onClose }: Props) {
  const { t } = useTranslation();
  const jobs = useBackupStore((s) => s.jobs);
  const clearHistory = useBackupStore((s) => s.clearHistory);
  const [tab, setTab] = useState<JobTab>("running");

  const counts: Record<JobTab, number> = { running: 0, done: 0, failed: 0 };
  jobs.forEach((j) => { counts[tabOf(j)] += 1; });
  const visible = jobs.filter((j) => tabOf(j) === tab);
  const hasFinished = counts.done + counts.failed > 0;

  const renderJob = (job: BackupJob) => {
    const path = job.filePath || job.outputPath;
    const kind = jobType(job);
    const warning = jobWarningKey(job);
    const scope = job.dbName ?? t(JOB_SCOPE_CONN_LABEL[kind]);
    return (
      <div key={job.id} className="flex flex-col gap-1">
        <JobRow
          title={<span title={path}>{fileNameOf(path)}</span>}
          subtitle={`${t(JOB_TYPE_LABEL[kind])}, ${scope}, ${new Date(job.startTime).toLocaleTimeString()}`}
          status={job.status === "completed" ? "done" : job.status}
          icon={kind === "restore" || kind === "download" ? "upload" : "download"}
          progress={hasPercentProgress(job) ? Math.min(100, Math.max(0, job.progress)) : undefined}
          progressLabel={hasPercentProgress(job) && job.total ? `${job.progress}% (${job.current ?? 0}/${job.total})` : undefined}
          error={warning ? [t(warning), job.error].filter(Boolean).join(" ") : job.error}
        />
        {kind === "export" && <ExportJobDetails job={job} />}
        {kind === "backup" && job.status === "running" && (job.table || job.rows !== undefined) && (
          <span className="ed-t-caption truncate font-mono text-[var(--text-secondary)]">
            {t("backupProgressRows").replace("{count}", (job.rows ?? 0).toLocaleString())}
            {job.table ? `, ${job.table}` : ""}
          </span>
        )}
        {(kind === "backup" || kind === "restore" || kind === "upload" || kind === "download") && <BackupCancelAction job={job} />}
      </div>
    );
  };

  return createPortal(
    <div className="ed-drawer-host [&_.ed-drawer]:pointer-events-auto" style={HOST_STYLE}>
      <Drawer
        title={t("tasksManagerTitle")}
        subtitle={counts.running > 0 ? t("activeTasksBadge") : undefined}
        icon="download"
        width={DRAWER_WIDTH}
        onClose={onClose}
      >
        <div className="flex flex-col gap-3">
          <Tabs
            label={t("tasksHistoryLabel")}
            value={tab}
            onChange={(v) => setTab(v as JobTab)}
            items={[
              { value: "running", label: t("bkJobsRunning"), count: counts.running },
              { value: "done", label: t("bkJobsDone"), count: counts.done },
              { value: "failed", label: t("bkJobsFailed"), count: counts.failed },
            ]}
          />
          {tab !== "running" && visible.length > 0 && (
            <div className="flex justify-end">
              <Button size="sm" variant="borderless" icon="trash" onClick={clearHistory}>{t("clearCompletedBtn")}</Button>
            </div>
          )}
          {visible.length === 0 ? (
            <EmptyState
              size="inline"
              icon="download"
              title={hasFinished || jobs.length > 0 ? t("bkJobsEmptyTab") : t("noTasksRecorded")}
              description={t("tasksManagerDesc")}
            />
          ) : (
            <div className="flex flex-col gap-3">{visible.map(renderJob)}</div>
          )}
        </div>
      </Drawer>
    </div>,
    document.body,
  );
}
