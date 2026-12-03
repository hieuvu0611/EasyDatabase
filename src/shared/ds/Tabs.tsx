import type { KeyboardEvent, ReactNode } from "react";
import { cx } from "./cx";
import { CountBadge } from "./CountBadge";
import { renderIcon } from "./Icon";
import type { IconRef } from "./types";

export interface TabItem {
  value: string;
  label: ReactNode;
  icon?: IconRef;
  count?: number;
}

export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (v: string) => void;
  label?: string;
  className?: string;
}

const ARROW_STEP: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };

export function Tabs({ items, value, onChange, label, className }: TabsProps) {
  const list = items ?? [];

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = ARROW_STEP[e.key];
    if (!step) return;
    const next = (index + step + list.length) % list.length;
    onChange(list[next].value);
    const sibling = e.currentTarget.parentElement?.children[next];
    if (sibling instanceof HTMLElement) sibling.focus();
  };

  return (
    <div role="tablist" className={cx("ed-tabs", className)} aria-label={label}>
      {list.map((tab, i) => {
        const isOn = tab.value === value;
        return (
          <button
            key={tab.value}
            role="tab"
            type="button"
            aria-selected={isOn}
            tabIndex={isOn ? 0 : -1}
            className="ed-tab"
            onClick={() => onChange(tab.value)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {renderIcon(tab.icon, 15)}
            {tab.label}
            {tab.count != null ? <CountBadge count={tab.count} tone={isOn ? "accent" : "neutral"} /> : null}
          </button>
        );
      })}
    </div>
  );
}
