import { useEffect, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  ).filter(
    (el) =>
      !el.hasAttribute("disabled") &&
      el.getAttribute("aria-hidden") !== "true" &&
      el.tabIndex !== -1
  );
}

/**
 * Traps Tab / Shift+Tab focus within `modalRef`, handles Escape to close,
 * and restores focus to the previously focused element on unmount.
 */
export function useModalFocusTrap(
  modalRef: RefObject<HTMLElement | null>,
  options?: {
    isOpen?: boolean;
    onClose?: () => void;
    initialFocusRef?: RefObject<HTMLElement | null>;
  }
) {
  const isOpen = options?.isOpen ?? true;
  const onClose = options?.onClose;
  const initialFocusRef = options?.initialFocusRef;

  useEffect(() => {
    if (!isOpen) return;

    const previouslyFocused =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;

    const modalEl = modalRef.current;
    if (modalEl) {
      const target =
        initialFocusRef?.current ?? getFocusableElements(modalEl)[0] ?? modalEl;
      target?.focus?.();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && onClose) {
        e.stopPropagation();
        onClose();
        return;
      }

      if (e.key !== "Tab") return;
      const root = modalRef.current;
      if (!root) return;

      const focusable = getFocusableElements(root);
      if (focusable.length === 0) {
        e.preventDefault();
        root.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const isInside = active ? root.contains(active) : false;

      if (e.shiftKey) {
        if (!isInside || active === first || active === root) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (!isInside || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (
        previouslyFocused &&
        typeof previouslyFocused.focus === "function" &&
        document.contains(previouslyFocused)
      ) {
        previouslyFocused.focus();
      }
    };
  }, [isOpen, modalRef, onClose, initialFocusRef]);
}
