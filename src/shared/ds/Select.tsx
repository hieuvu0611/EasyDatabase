import { useId, useRef, useState, type HTMLAttributes, type KeyboardEvent } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { Combobox } from "./Combobox";
import { Icon, renderIcon } from "./Icon";
import { Listbox, normalizeOptions, type SelectOption } from "./Listbox";
import { stepIndex, useListboxKeys } from "./useListboxKeys";
import { useAnchoredPopup } from "./useAnchoredPopup";

export type { SelectOption } from "./Listbox";

/** Option lists longer than this become a searchable Combobox automatically. */
export const COMBOBOX_THRESHOLD = 8;

/** Mimics the bit of a change event call sites read: `e.target.value`. */
export interface SelectChange {
  target: { value: string };
}

export interface SelectProps
  extends Omit<HTMLAttributes<HTMLElement>, "onChange" | "defaultValue"> {
  options: Array<string | SelectOption>;
  value?: string;
  defaultValue?: string;
  onChange?: (e: SelectChange) => void;
  size?: "sm" | "md";
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  name?: string;
  id?: string;
  /** Force (true) or forbid (false) the searchable combobox. Default: on above COMBOBOX_THRESHOLD options. */
  searchable?: boolean;
}

/** Themed dropdown (never the native select). Many options → searchable Combobox. */
export function Select(props: SelectProps) {
  const count = props.options?.length ?? 0;
  const searchable = props.searchable ?? count > COMBOBOX_THRESHOLD;
  return searchable ? <Combobox {...props} /> : <SimpleSelect {...props} />;
}

function SimpleSelect({
  options: rawOptions, value, defaultValue, onChange, size = "md", placeholder, invalid, disabled,
  name, id, className, searchable: _searchable, ...rest
}: SelectProps) {
  const { t } = useTranslation();
  const uid = useId();
  const listId = `${uid}-list`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const options = normalizeOptions(rawOptions);
  const [inner, setInner] = useState(defaultValue ?? "");
  const current = value ?? inner;
  const selectedIndex = options.findIndex((o) => o.value === current);
  const [active, setActive] = useState(0);
  const { pos, isOpen, open, close } = useAnchoredPopup(wrapRef);

  const openList = () => {
    if (disabled) return;
    setActive(selectedIndex >= 0 ? selectedIndex : Math.max(0, stepIndex(options, -1, 1)));
    open();
  };
  const pick = (o: SelectOption) => {
    if (value === undefined) setInner(o.value);
    onChange?.({ target: { value: o.value } });
    close();
  };
  const handleKeys = useListboxKeys({
    isOpen, options, activeIndex: active, setActiveIndex: setActive, open: openList, close, pick,
  });
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (handleKeys(e)) return;
    if (!isOpen && (e.key === " " || e.key === "Enter")) { e.preventDefault(); openList(); }
    if (e.key === "Tab") close();
  };

  const shown = selectedIndex >= 0 ? options[selectedIndex].label : "";
  const shownIcon = selectedIndex >= 0 ? options[selectedIndex].icon : undefined;
  const shownIconColor = selectedIndex >= 0 ? options[selectedIndex].iconColor : undefined;

  return (
    <div
      ref={wrapRef}
      className={cx("ed-input", "ed-input-select", size === "sm" && "ed-input-sm", invalid && "is-invalid", disabled && "is-disabled", className)}
    >
      <button
        type="button"
        id={id}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-activedescendant={isOpen ? `${listId}-${active}` : undefined}
        aria-invalid={invalid ? "true" : undefined}
        disabled={disabled}
        className="ed-select-btn"
        onClick={() => (isOpen ? close() : openList())}
        onKeyDown={onKeyDown}
        {...rest}
      >
        {shownIcon ? <span className="ed-select-lead" style={shownIconColor ? { color: shownIconColor } : undefined}>{renderIcon(shownIcon, 16)}</span> : null}
        <span className={cx("ed-select-value", !shown && "is-placeholder")}>
          {shown || placeholder || t("dsSelectPlaceholder")}
        </span>
      </button>
      <Icon name="chevrons-ud" size={14} strokeWidth={2} className="ed-chev" />
      {name ? <input type="hidden" name={name} value={current} /> : null}
      {pos ? (
        <Listbox
          id={listId} pos={pos} options={options} selectedValue={current} activeIndex={active}
          emptyLabel={t("dsSelectNoResults")} onPick={pick} onHover={setActive}
        />
      ) : null}
    </div>
  );
}
