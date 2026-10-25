import { useState, useEffect, useCallback } from "react";
import { listen } from "@tauri-apps/api/event";

export function useAppCloseGuard() {
  const [showConfirm, setShowConfirm] = useState(false);

  const requestClose = useCallback(() => {
    setShowConfirm(true);
  }, []);

  const cancelClose = useCallback(() => {
    setShowConfirm(false);
  }, []);

  useEffect(() => {
    let unlistenTauriEvent: (() => void) | undefined;

    // Listen to backend request-exit-confirm event (triggered by CloseRequested and ExitRequested)
    listen("request-exit-confirm", () => {
      setShowConfirm(true);
    })
      .then((unlisten) => {
        unlistenTauriEvent = unlisten;
      })
      .catch(() => {
        // Ignored if outside Tauri shell
      });

    // Browser dev fallback (when running Vite preview in a normal web browser)
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      unlistenTauriEvent?.();
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  return {
    showConfirm,
    requestClose,
    cancelClose,
  };
}
