import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Focus trap for Modal/Drawer: focuses `[data-autofocus]` first, traps Tab, Escape calls onEsc, restores focus on close. */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean, onEsc?: () => void) {
  const escRef = useRef(onEsc);
  useEffect(() => {
    escRef.current = onEsc;
  });

  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const prev = document.activeElement as HTMLElement | null;
    const first =
      el.querySelector<HTMLElement>("[data-autofocus]") ??
      el.querySelector<HTMLElement>(`.ed-modal-body ${FOCUSABLE}`) ??
      el.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // A non-empty SearchField or open popup consumes the first Escape before closing the dialog.
        const t = e.target;
        const clearsSearch = t instanceof HTMLInputElement && t.type === "search" && t.value !== "";
        const closesPopup = t instanceof HTMLElement && t.getAttribute("aria-expanded") === "true";
        if (e.defaultPrevented || !escRef.current || clearsSearch || closesPopup) return;
        const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]'))
          .filter((n) => n.offsetParent !== null || getComputedStyle(n).position === "fixed");
        const top = dialogs[dialogs.length - 1];
        if (top && top !== el && !el.contains(top)) return;
        e.preventDefault();
        e.stopPropagation();
        escRef.current();
        return;
      }
      if (e.key !== "Tab" || !el.contains(e.target as Node | null)) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null);
      if (!items.length) return;
      const a = items[0];
      const z = items[items.length - 1];
      if (e.shiftKey && document.activeElement === a) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && document.activeElement === z) {
        e.preventDefault();
        a.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.({ preventScroll: true });
    };
  }, [ref, active]);
}
