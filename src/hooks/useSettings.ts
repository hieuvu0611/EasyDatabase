import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "../stores/settingsStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import {
  applyFontSettings,
  migrateFontFamilies,
  stepUiZoom,
  UI_ZOOM,
  uiZoomPercent,
} from "../shared/ui/applyFontSettings";

const SETTINGS_CACHE_KEY = "easydatabase:settings";

function writeSettingsCache(s: Settings): void {
  try {
    if (typeof localStorage === "undefined") return;
    const redacted: Settings = {
      ...s,
      ai: {
        ...s.ai,
        claude_api_key: "",
        openai_api_key: "",
        models: s.ai.models?.map((m) => ({ ...m, api_key: "" })),
      },
    };
    localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(redacted));
  } catch {
    // Ignore storage quota or SSR errors
  }
}

function readSettingsCache(): Settings | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(SETTINGS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      editor: { ...DEFAULT_SETTINGS.editor, ...(parsed.editor ?? {}) },
      query: { ...DEFAULT_SETTINGS.query, ...(parsed.query ?? {}) },
      security: { ...DEFAULT_SETTINGS.security, ...(parsed.security ?? {}) },
      ai: { ...DEFAULT_SETTINGS.ai, ...(parsed.ai ?? {}) },
      backup: { ...DEFAULT_SETTINGS.backup, ...(parsed.backup ?? {}) },
    };
  } catch {
    return null;
  }
}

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
  writeSettingsCache(next);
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

  const loadSettings = async () => {
    try {
      const s = await invoke<Settings>("load_settings");
      const migrated = migrateFontFamilies(s);
      store.setSettings(migrated);
      writeSettingsCache(migrated);
      store.setLoaded();
    } catch (e) {
      const cached = readSettingsCache();
      if (cached) {
        store.setSettings(migrateFontFamilies(cached));
      }
      // Still mark loaded so the app doesn't hang — but keep cached/defaults
      store.setLoaded();
      console.warn("Settings load failed, using fallback:", e);
    }
  };

  const saveSettings = async (s: Settings) => {
    store.setSettings(s);
    writeSettingsCache(s);
    const saved = await invoke<Settings>("save_settings", { settings: s });
    const resolved =
      saved && typeof saved === "object" && "language" in saved
        ? migrateFontFamilies(saved)
        : s;
    store.setSettings(resolved);
    writeSettingsCache(resolved);
    return resolved;
  };

  const checkOllama = async (): Promise<boolean> => {
    return invoke<boolean>("check_ollama");
  };

  return { loadSettings, saveSettings, checkOllama, settings: store.settings };
}
