import type { ReactNode } from "react";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import type { IconRef, Tone } from "./types";

export interface EmptyStateProps {
  icon?: IconRef;
  tone?: Tone;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  size?: "full" | "inline";
}

export function EmptyState({ icon, title, description, actions, size }: EmptyStateProps) {
  const inline = size === "inline";
  return (
    <div className={cx("ed-empty", inline ? "ed-empty-inline" : "ed-empty-full")} role="status">
      {icon ? renderIcon(icon, inline ? 20 : 28) : null}
      <div className="ed-empty-title">{title}</div>
      {description ? <div className="ed-empty-desc">{description}</div> : null}
      {actions ? <div className="ed-empty-actions">{actions}</div> : null}
    </div>
  );
}
