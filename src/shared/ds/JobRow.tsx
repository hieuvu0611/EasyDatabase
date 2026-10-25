import type { ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { Alert } from "./Alert";
import { Badge } from "./Badge";
import { IconTile } from "./IconTile";
import { ProgressBar } from "./ProgressBar";
import { Spinner } from "./Spinner";
import type { IconRef, Tone } from "./types";

export interface JobRowProps {
  title: ReactNode;
  subtitle?: ReactNode;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress?: number;
  progressLabel?: string;
  error?: ReactNode;
  icon?: IconRef;
  actions?: ReactNode;
}

const JOB = {
  running: { tone: "accent", key: "dsDataJobRunning" },
  done: { tone: "success", key: "dsDataJobDone" },
  failed: { tone: "destructive", key: "dsDataJobFailed" },
  queued: { tone: "neutral", key: "dsDataJobQueued" },
  cancelled: { tone: "neutral", key: "dsDataJobCancelled" },
} as const;

export function JobRow({ title, subtitle, status, progress, progressLabel, error, icon, actions }: JobRowProps) {
  const { t } = useTranslation();
  const s = JOB[status] ?? JOB.queued;
  const tileTone: Tone = status === "failed" ? "destructive" : status === "done" ? "success" : "neutral";
  return (
    <div className="ed-job">
      <IconTile icon={icon || "download"} size="md" tone={tileTone} />
      <div className="ed-job-main">
        <div className="ed-job-top">
          <span className="ed-job-name">{title}</span>
          <Badge tone={s.tone} size="xs">
            {status === "running" ? <Spinner size={14} /> : null}
            {t(s.key)}
          </Badge>
        </div>
        {subtitle ? <div className="ed-job-sub">{subtitle}</div> : null}
        {status === "running" || status === "queued" ? <ProgressBar value={progress} label={progressLabel} /> : null}
        {error ? <Alert tone="destructive" compact>{error}</Alert> : null}
      </div>
      {actions ? <div className="ed-card-actions">{actions}</div> : null}
    </div>
  );
}
