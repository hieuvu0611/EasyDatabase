import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Icon, renderIcon } from "./Icon";
import type { PopupPos } from "./useAnchoredPopup";
import type { IconRef } from "./types";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Secondary line (e.g. engine, host). */
  description?: string;
  /** Leading icon shown in the list and in the closed Select. */
  icon?: IconRef;
  /** Token colour for the icon, e.g. "var(--success)". Defaults to secondary text. */
  iconColor?: string;
}

export function normalizeOptions(options: Array<string | SelectOption> | undefined): SelectOption[] {
  return (options ?? []).map((o) => (typeof o === "string" ? { value: o, label: o } : o));
}

interface ListboxProps {
  id: string;
  pos: PopupPos;
  options: SelectOption[];
  selectedValue: string;
  activeIndex: number;
  emptyLabel: string;
  onPick: (option: SelectOption) => void;
  onHover: (index: number) => void;
}

/** The popup list shared by Select and Combobox. Focus stays on the trigger (aria-activedescendant). */
export function Listbox({ id, pos, options, selectedValue, activeIndex, emptyLabel, onPick, onHover }: ListboxProps) {
  const activeRef = useRef<HTMLDivElement>(null);
  useEffect(() => { activeRef.current?.scrollIntoView?.({ block: "nearest" }); }, [activeIndex]);

  return createPortal(
    <div
      id={id}
      role="listbox"
      className="ed-listbox"
      style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxHeight }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {options.length === 0 ? (
        <div className="ed-listbox-empty ed-t-caption">{emptyLabel}</div>
      ) : (
        options.map((o, i) => {
          const selected = o.value === selectedValue;
          return (
            <div
              key={o.value}
              id={`${id}-${i}`}
              ref={i === activeIndex ? activeRef : undefined}
              role="option"
              aria-selected={selected}
              aria-disabled={o.disabled || undefined}
              className={`ed-listbox-item${i === activeIndex ? " is-active" : ""}${o.disabled ? " is-disabled" : ""}`}
              onMouseEnter={() => !o.disabled && onHover(i)}
              onClick={() => !o.disabled && onPick(o)}
            >
              {o.icon ? <span className="ed-listbox-lead" style={o.iconColor ? { color: o.iconColor } : undefined}>{renderIcon(o.icon, 16)}</span> : null}
              <span className="ed-listbox-text">
                <span className="ed-listbox-label">{o.label}</span>
                {o.description ? <span className="ed-listbox-desc ed-t-caption">{o.description}</span> : null}
              </span>
              {selected ? <Icon name="check" size={14} strokeWidth={2} /> : null}
            </div>
          );
        })
      )}
    </div>,
    document.body,
  );
}
