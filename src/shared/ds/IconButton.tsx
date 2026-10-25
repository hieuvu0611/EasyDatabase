import type { ButtonHTMLAttributes } from "react";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import { Tooltip } from "./Tooltip";
import { ICON_BY_SIZE, resolveVariant, type LegacyVariant } from "./primitiveUtils";
import type { ControlSize, IconRef } from "./types";

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconRef;
  /** Tooltip + aria-label */
  label: string;
  shortcut?: string;
  /** sm 24 · md 28 (default) · lg 32 */
  size?: ControlSize;
  variant?: "secondary" | "destructive" | LegacyVariant;
  pressed?: boolean;
  /** number → count, true → dot */
  badge?: number | string | boolean;
  tooltip?: boolean;
}

export function IconButton({
  icon,
  label,
  shortcut,
  size = "md",
  variant,
  pressed,
  badge,
  tooltip,
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  const btn = (
    <button
      type={type}
      {...rest}
      className={cx(
        "ed-iconbtn",
        size !== "md" && `ed-iconbtn-${size}`,
        variant && `ed-iconbtn-${resolveVariant(variant)}`,
        className,
      )}
      aria-label={label}
      aria-pressed={pressed != null ? pressed : undefined}
    >
      {renderIcon(icon, ICON_BY_SIZE[size])}
      {badge === true ? (
        <span className="ed-iconbtn-badge dot" />
      ) : badge != null && badge !== false ? (
        <span className="ed-iconbtn-badge">{badge}</span>
      ) : null}
    </button>
  );
  return tooltip === false ? (
    btn
  ) : (
    <Tooltip label={label} shortcut={shortcut}>
      {btn}
    </Tooltip>
  );
}
