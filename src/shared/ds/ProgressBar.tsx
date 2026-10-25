import { cx } from "./cx";

const INDETERMINATE_FILL_PERCENT = 35;

export interface ProgressBarProps {
  /** 0–100; omit for indeterminate */
  value?: number;
  label?: string;
  tone?: "success" | "destructive";
}

export function ProgressBar({ value, label, tone }: ProgressBarProps) {
  const isIndeterminate = value == null;
  return (
    <div
      className={cx("ed-progress", tone && `ed-progress-${tone}`, isIndeterminate && "ed-progress-indeterminate")}
      role="progressbar"
      aria-valuenow={isIndeterminate ? undefined : value}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      {label || !isIndeterminate ? (
        <div className="ed-progress-head">
          <span>{label}</span>
          {isIndeterminate ? null : <span>{`${Math.round(value)}%`}</span>}
        </div>
      ) : null}
      <div className="ed-progress-track">
        <div className="ed-progress-fill" style={{ width: `${isIndeterminate ? INDETERMINATE_FILL_PERCENT : value}%` }} />
      </div>
    </div>
  );
}
