import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "../stores/settingsStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useToast } from "../shared/ui/Toast";
import { useTranslation } from "./useTranslation";
import {
  applyFontSettings,
  migrateFontFamilies,
  stepUiZoom,
  UI_ZOOM,
  uiZoomPercent,
} from "../shared/ui/applyFontSettings";

export function changeAppZoom(action: "in" | "out" | "reset" | number): number {
  const store = useSettingsStore.getState();
  const current = store.settings;
  const currentZoom = uiZoomPercent(current.ui_zoom);
  const nextZoom =
    typeof action === "number"
      ? uiZoomPercent(action)
      : action === "reset"
        ? UI_ZOOM.fallback
        : stepUiZoom(currentZoom, action === "in" ? 1 : -1);

  const next: Settings = { ...current, ui_zoom: nextZoom };
  store.setSettings(next);
  applyFontSettings(next);
  void invoke<Settings>("save_settings", { settings: next }).catch(() => {
    // Keep in-memory zoom active even if backend persistence is unavailable in preview/tests
  });
  return nextZoom;
}

export function handleAppZoomKeyDown(e: KeyboardEvent): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return false;

  if (
    e.key === "+" ||
    e.key === "=" ||
    e.code === "Equal" ||
    e.code === "NumpadAdd"
  ) {
    e.preventDefault();
    changeAppZoom("in");
    return true;
  }

  if (
    e.key === "-" ||
    e.key === "_" ||
    e.code === "Minus" ||
    e.code === "NumpadSubtract"
  ) {
    e.preventDefault();
    changeAppZoom("out");
    return true;
  }

  if (
    !e.shiftKey &&
    (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0")
  ) {
    e.preventDefault();
    changeAppZoom("reset");
    return true;
  }

  return false;
}

export function useSettings() {
  const store = useSettingsStore();
  const { toast } = useToast();
  const { t } = useTranslation();

  const loadSettings = async () => {
    try {
      const s = await invoke<Settings>("load_settings");
      store.setSettings(migrateFontFamilies(s));
      store.setLoaded();
    } catch (e) {
      // Still mark loaded so the app doesn't hang — but keep defaults
      store.setLoaded();
      console.warn("Settings load failed, using defaults:", e);
      toast(`${t("settingsLoadFail")}: ${String(e)}`, "error");
    }
  };

  const saveSettings = async (s: Settings) => {
    const saved = await invoke<Settings>("save_settings", { settings: s });
    store.setSettings(saved);
    return saved;
  };

  const checkOllama = async (): Promise<boolean> => {
    return invoke<boolean>("check_ollama");
  };

  return { loadSettings, saveSettings, checkOllama, settings: store.settings };
}
