import { useEffect, useRef } from "react";
import { useSettingsStore } from "../../stores/settingsStore";
import { useUpdaterStore } from "./updaterStore";

const STARTUP_CHECK_DELAY_MS = 3000;

export function useAppUpdater(enabled: boolean): void {
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const autoCheckUpdates = useSettingsStore((s) => s.settings.auto_check_updates);
  const initVersion = useUpdaterStore((s) => s.initVersion);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const didAutoCheckRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    void initVersion();
  }, [enabled, initVersion]);

  useEffect(() => {
    if (!enabled || !settingsLoaded || !autoCheckUpdates || didAutoCheckRef.current) {
      return;
    }
    didAutoCheckRef.current = true;
    const timer = window.setTimeout(() => {
      void checkForUpdates({ silent: true });
    }, STARTUP_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, settingsLoaded, autoCheckUpdates, checkForUpdates]);
}
