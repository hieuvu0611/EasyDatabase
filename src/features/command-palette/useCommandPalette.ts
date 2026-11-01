import { useEffect } from "react";
import { create } from "zustand";

interface PaletteState {
  open: boolean;
  setOpen: (o: boolean) => void;
  toggle: () => void;
}

export const usePaletteStore = create<PaletteState>((set, get) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set({ open: !get().open }),
}));

/** Cmd/Ctrl+K toggles the palette. Disabled while another modal owns the keyboard. Escape is handled by the palette dialog itself. */
export function usePaletteHotkey(enabled: boolean): void {
  const toggle = usePaletteStore((s) => s.toggle);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        if (
          !usePaletteStore.getState().open &&
          typeof document !== "undefined" &&
          document.querySelector('[aria-modal="true"]:not([data-testid="settings-page"])') !== null
        ) {
          return;
        }
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, toggle]);
}
