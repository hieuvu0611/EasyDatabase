import type { CSSProperties, ReactNode } from "react";
import { cx } from "./cx";
import { IconTile } from "./IconTile";
import type { ToneInput } from "./primitiveUtils";
import type { IconRef } from "./types";

export interface CardProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  icon?: IconRef;
  tone?: ToneInput;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  bodyStyle?: CSSProperties;
}

export function Card({ title, subtitle, icon, tone, actions, children, className, style, bodyStyle }: CardProps) {
  const hasHead = Boolean(title || icon || actions);
  return (
    <section className={cx("ed-card", className)} style={style}>
      {hasHead ? (
        <header className={cx("ed-card-head", !children && "no-body")}>
          {icon ? <IconTile icon={icon} tone={tone} size="sm" /> : null}
          <div className="ed-card-titles">
            {title ? <div className="ed-card-title">{title}</div> : null}
            {subtitle ? <div className="ed-card-sub">{subtitle}</div> : null}
          </div>
          {actions ? <div className="ed-card-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children ? (
        <div className="ed-card-body" style={bodyStyle}>
          {children}
        </div>
      ) : null}
    </section>
  );
}
