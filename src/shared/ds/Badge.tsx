import type { ReactNode } from "react";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import { resolveTone, type ToneInput } from "./primitiveUtils";
import type { IconRef } from "./types";

const BADGE_ICON_SIZE = 14;
const DOT_SIZE = 6;

export interface BadgeProps {
  tone?: ToneInput;
  variant?: "soft" | "outline" | "solid";
  size?: "sm" | "xs";
  icon?: IconRef;
  dot?: boolean;
  mono?: boolean;
  upper?: boolean;
  title?: string;
  className?: string;
  children?: ReactNode;
}

export function Badge({
  tone = "neutral",
  variant = "soft",
  size,
  icon,
  dot,
  mono,
  upper,
  title,
  className,
  children,
}: BadgeProps) {
  return (
    <span
      className={cx(
        "ed-badge",
        `ed-badge-${resolveTone(tone)}`,
        variant,
        size === "xs" && "ed-badge-xs",
        mono && "is-mono",
        upper && "is-upper",
        className,
      )}
      title={title}
    >
      {dot ? <span className="ed-dot" style={{ background: "currentColor", width: DOT_SIZE, height: DOT_SIZE }} /> : null}
      {renderIcon(icon, BADGE_ICON_SIZE)}
      {/* mono badges carry code (SQL types, verbs, key columns): mark it up as code */}
      {mono ? <code className="ed-badge-code">{children}</code> : children}
    </span>
  );
}
