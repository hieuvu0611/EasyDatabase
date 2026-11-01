import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "../../stores/settingsStore";

export const loadSettings = (): Promise<Settings> => invoke<Settings>("load_settings");

export const saveSettings = (settings: Settings): Promise<Settings> =>
  invoke<Settings>("save_settings", { settings });

export const checkOllama = (): Promise<boolean> => invoke<boolean>("check_ollama");
