import type { KeyboardEvent, ReactNode } from "react";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import type { IconRef } from "./types";

export interface SegmentedOption {
  value: string;
  label: ReactNode;
  icon?: IconRef;
  /** colour token for a leading dot, e.g. "destructive" */
  dot?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps {
  options: SegmentedOption[];
  value: string;
  onChange: (v: string) => void;
  size?: "sm" | "md";
  fullWidth?: boolean;
  wrap?: boolean;
  label?: string;
}

const ARROW_STEP: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };

export function SegmentedControl({ options, value, onChange, size = "md", fullWidth, wrap, label }: SegmentedControlProps) {
  const opts = options ?? [];

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = ARROW_STEP[e.key];
    if (!step) return;
    e.preventDefault();
    let next = index;
    do {
      next = (next + step + opts.length) % opts.length;
    } while (opts[next].disabled && next !== index);
    onChange(opts[next].value);
    const sibling = e.currentTarget.parentElement?.children[next];
    if (sibling instanceof HTMLElement) sibling.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx("ed-seg", size === "sm" && "ed-seg-sm", fullWidth && "full", wrap && "is-wrap")}
    >
      {opts.map((o, i) => {
        const isOn = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={isOn}
            tabIndex={isOn ? 0 : -1}
            disabled={o.disabled}
            className="ed-seg-item"
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {o.dot ? <span className="ed-dot" style={{ background: `var(--${o.dot})` }} /> : null}
            {renderIcon(o.icon, size === "sm" ? 14 : 15)}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
