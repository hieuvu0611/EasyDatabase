import type { ButtonHTMLAttributes } from "react";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import { Spinner } from "./Spinner";
import { Tooltip } from "./Tooltip";
import { ICON_BY_SIZE, resolveVariant, type LegacyVariant } from "./primitiveUtils";
import type { ControlSize, IconRef } from "./types";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: main action · destructive: first step of a delete · destructive-primary: final irreversible confirm */
  variant?: "primary" | "secondary" | "borderless" | "destructive" | "destructive-primary" | LegacyVariant;
  /** sm 24 · md 28 (default) · lg 32 */
  size?: ControlSize;
  icon?: IconRef;
  iconEnd?: IconRef;
  loading?: boolean;
  /** Shown in a help tag when disabled. Required for a disabled default button. */
  disabledReason?: string;
}

export function Button({
  variant,
  size = "md",
  icon,
  iconEnd,
  loading,
  disabledReason,
  className,
  children,
  type = "button",
  disabled,
  ...rest
}: ButtonProps) {
  const resolved = resolveVariant(variant ?? "secondary");
  const iconSize = ICON_BY_SIZE[size];
  const hasLabel = children != null && children !== false && children !== "";
  const btn = (
    <button
      type={type}
      {...rest}
      className={cx("ed-btn", `ed-btn-${resolved}`, size !== "md" && `ed-btn-${size}`, className)}
      disabled={disabled || loading}
      aria-busy={loading ? "true" : undefined}
    >
      {loading ? <Spinner size={Math.max(14, iconSize - 2)} /> : renderIcon(icon, iconSize)}
      {hasLabel ? <span className="ed-btn-label">{children}</span> : null}
      {renderIcon(iconEnd, iconSize)}
    </button>
  );
  return disabled && disabledReason ? (
    <Tooltip label={disabledReason}>
      <span tabIndex={0}>{btn}</span>
    </Tooltip>
  ) : (
    btn
  );
}
