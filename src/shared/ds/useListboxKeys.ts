import type { KeyboardEvent } from "react";
import type { SelectOption } from "./Listbox";

interface Args {
  isOpen: boolean;
  options: SelectOption[];
  activeIndex: number;
  setActiveIndex: (i: number) => void;
  open: () => void;
  close: () => void;
  pick: (o: SelectOption) => void;
}

/** Next enabled index from `from` in direction `dir` (wraps), or -1 when none. */
export function stepIndex(options: SelectOption[], from: number, dir: 1 | -1): number {
  const n = options.length;
  for (let k = 1; k <= n; k += 1) {
    const i = (from + dir * k + n * k) % n;
    if (!options[i].disabled) return i;
  }
  return -1;
}

/** Shared ARIA combobox keyboard model: arrows move, Enter picks, Escape closes, Home/End jump. */
export function useListboxKeys({ isOpen, options, activeIndex, setActiveIndex, open, close, pick }: Args) {
  return (e: KeyboardEvent<HTMLElement>): boolean => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen) { open(); return true; }
      const next = stepIndex(options, activeIndex, e.key === "ArrowDown" ? 1 : -1);
      if (next >= 0) setActiveIndex(next);
      return true;
    }
    if (e.key === "Home" || e.key === "End") {
      if (!isOpen) return false;
      e.preventDefault();
      const next = e.key === "Home" ? stepIndex(options, -1, 1) : stepIndex(options, options.length, -1);
      if (next >= 0) setActiveIndex(next);
      return true;
    }
    if (e.key === "Enter" && isOpen) {
      const target = options[activeIndex];
      if (target && !target.disabled) { e.preventDefault(); pick(target); }
      return true;
    }
    if (e.key === "Escape" && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      close();
      return true;
    }
    return false;
  };
}
