import type { ReactNode } from "react";
import { CountBadge } from "./CountBadge";

export interface SectionLabelProps {
  children: ReactNode;
  count?: number;
  actions?: ReactNode;
  level?: number;
}

export function SectionLabel({ children, count, actions, level = 3 }: SectionLabelProps) {
  return (
    <div className="ed-section-label" role="heading" aria-level={level}>
      {children}
      {count != null ? <CountBadge count={count} /> : null}
      {actions ? <span className="ed-section-actions">{actions}</span> : null}
    </div>
  );
}
