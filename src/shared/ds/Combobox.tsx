import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { Icon } from "./Icon";
import { Listbox, normalizeOptions, type SelectOption } from "./Listbox";
import type { SelectChange, SelectProps } from "./Select";
import { stepIndex, useListboxKeys } from "./useListboxKeys";
import { useAnchoredPopup } from "./useAnchoredPopup";

export interface ComboboxProps extends Omit<SelectProps, "searchable"> {
  onChange?: (e: SelectChange) => void;
}

const norm = (s: string) => s.toLowerCase();

/** Searchable single-select: type to filter, arrows + Enter to pick, Escape to close. */
export function Combobox({
  options: rawOptions, value, defaultValue, onChange, size = "md", placeholder, invalid, disabled,
  name, id, className, ...rest
}: ComboboxProps & { searchable?: boolean }) {
  const { t } = useTranslation();
  const { searchable: _s, ...inputRest } = rest as typeof rest & { searchable?: boolean };
  const uid = useId();
  const listId = `${uid}-list`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const all = useMemo(() => normalizeOptions(rawOptions), [rawOptions]);
  const [inner, setInner] = useState(defaultValue ?? "");
  const current = value ?? inner;
  const selected = all.find((o) => o.value === current);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const { pos, isOpen, open, close } = useAnchoredPopup(wrapRef);

  const filtered = useMemo(() => {
    if (!query) return all;
    const q = norm(query);
    return all.filter((o) => norm(o.label).includes(q) || norm(o.value).includes(q) || norm(o.description ?? "").includes(q));
  }, [all, query]);

  const openList = () => {
    if (disabled) return;
    const idx = all.findIndex((o) => o.value === current);
    setQuery(null);
    setActive(idx >= 0 ? idx : Math.max(0, stepIndex(all, -1, 1)));
    open();
  };
  const closeList = () => { setQuery(null); close(); };
  const pick = (o: SelectOption) => {
    if (value === undefined) setInner(o.value);
    onChange?.({ target: { value: o.value } });
    closeList();
  };
  const handleKeys = useListboxKeys({
    isOpen, options: filtered, activeIndex: active, setActiveIndex: setActive, open: openList, close: closeList, pick,
  });
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (handleKeys(e)) return;
    if (e.key === "Tab") closeList();
  };
  const onType = (text: string) => {
    if (!isOpen) open();
    setQuery(text);
    setActive(Math.max(0, stepIndex(all.filter((o) => norm(o.label).includes(norm(text))), -1, 1)));
  };

  return (
    <div
      ref={wrapRef}
      className={cx("ed-input", "ed-input-select", "ed-combobox", size === "sm" && "ed-input-sm", invalid && "is-invalid", disabled && "is-disabled", className)}
    >
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-activedescendant={isOpen && filtered.length ? `${listId}-${active}` : undefined}
        aria-invalid={invalid ? "true" : undefined}
        disabled={disabled}
        value={query ?? selected?.label ?? ""}
        placeholder={isOpen && selected ? selected.label : placeholder || t("dsSelectPlaceholder")}
        onChange={(e) => onType(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onClick={() => { if (!isOpen) openList(); }}
        onKeyDown={onKeyDown}
        {...inputRest}
      />
      <Icon name="chevrons-ud" size={14} strokeWidth={2} className="ed-chev" />
      {name ? <input type="hidden" name={name} value={current} /> : null}
      {pos ? (
        <Listbox
          id={listId} pos={pos} options={filtered} selectedValue={current} activeIndex={Math.min(active, Math.max(0, filtered.length - 1))}
          emptyLabel={t("dsSelectNoResults")} onPick={pick} onHover={setActive}
        />
      ) : null}
    </div>
  );
}
