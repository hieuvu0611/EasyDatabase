import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { QueryResult } from "../../shared/types";

export const loadErLayout = (connId: string, database?: string) =>
  invoke<string | null>("load_er_layout", { connId, database });

export const saveErLayout = (connId: string, layoutJson: string, database?: string) =>
  invoke<void>("save_er_layout", { connId, layoutJson, database });

export const executeErSql = (connId: string, sql: string, namespace?: string) =>
  invoke<QueryResult>("run_query", { connId, sql, ...(namespace ? { namespace } : {}) });

export const aiArrangeErLayout = (schemaJson: string, customPrompt?: string) =>
  invoke<string>("ai_arrange_er_layout", {
    schemaJson,
    ...(customPrompt && customPrompt.trim() ? { customPrompt: customPrompt.trim() } : {}),
  });

export const openErPopoutWindow = async (
  connId: string,
  dbType: string,
  database?: string
): Promise<void> => {
  try {
    await invoke<string>("open_er_popout_window", {
      connId,
      dbType,
      database: database || null,
    });
    return;
  } catch {
    // Fallback for browser / Vite dev environment
    if (typeof window !== "undefined") {
      const params = new URLSearchParams({
        er_popout: "1",
        connId,
        dbType,
        ...(database ? { database } : {}),
      });
      window.open(
        `${window.location.pathname}?${params.toString()}`,
        `er_popout_${connId}_${database || "default"}`,
        "popup=yes,width=1440,height=900,resizable=yes"
      );
    }
  }
};

export const setNativeWindowFullscreen = async (fullscreen: boolean): Promise<void> => {
  try {
    const win = getCurrentWindow();
    await win.setFullscreen(fullscreen);
    return;
  } catch {
    // Fallback to standard browser Fullscreen API if available
    try {
      if (typeof document !== "undefined") {
        if (fullscreen && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen?.();
        } else if (!fullscreen && document.fullscreenElement) {
          await document.exitFullscreen?.();
        }
      }
    } catch {
      // Ignore if blocked by browser gesture policy; CSS fullscreen still applies
    }
  }
};
