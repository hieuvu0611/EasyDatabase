import { useEffect, useRef, useState } from "react";
import { useSettingsStore, type Settings } from "../../stores/settingsStore";
import { useSettings } from "../../hooks/useSettings";
import { useConnectionStore } from "../connection/connectionStore";
import { loadSavedConnections } from "../connection/connectionApi";
import { useThemeStore } from "../../stores/themeStore";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { applyFontSettings } from "../../shared/ui/applyFontSettings";
import { Button, Sidebar, SidebarItem, SectionLabel } from "../../shared/ds";
import { GeneralSettingsTab } from "./GeneralSettingsTab";
import { EditorSettingsTab } from "./EditorSettingsTab";
import { AiMcpSettingsTab } from "./AiMcpSettingsTab";
import { SecuritySettingsTab, AuditSettingsTab } from "./SecurityAuditTabs";

export type SettingsTabId =
  | "general"
  | "editor"
  | "ai"
  | "ai-models"
  | "ai-knowledge"
  | "ai-mcp"
  | "security"
  | "audit";

interface Props {
  onClose: () => void;
  initialTab?: SettingsTabId;
}

const AUTOSAVE_DELAY_MS = 700;

const FONT_LIMITS = {
  system_font_size: [9, 24],
  table_font_size: [9, 24],
  editor_font_size: [9, 32],
  desc_font_size: [8, 24],
  ui_zoom: [70, 200],
} as const;

function clampInt(
  val: number | undefined,
  min: number,
  max: number,
  fallback: number
): number {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n) || Number(val) <= 0) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function sanitize(draft: Settings): Settings {
  const next: Settings = {
    ...draft,
    editor: {
      ...draft.editor,
      tab_size: clampInt(draft.editor.tab_size, 2, 8, 4),
    },
    query: {
      ...draft.query,
      default_limit: clampInt(draft.query.default_limit, 1, 1_000_000, 500),
      max_rows_in_memory: clampInt(
        draft.query.max_rows_in_memory,
        100,
        1_000_000,
        5000
      ),
    },
    mcp_port: clampInt(draft.mcp_port, 1, 65535, 3456),
  };
  for (const key of Object.keys(FONT_LIMITS) as (keyof typeof FONT_LIMITS)[]) {
    const [min, max] = FONT_LIMITS[key];
    const fallback = key === "ui_zoom" ? 100 : key === "table_font_size" ? 12 : min;
    const raw = Number(next[key]);
    const valid = Number.isFinite(raw) && raw > 0 ? raw : fallback;
    next[key] = Math.min(max, Math.max(min, valid));
  }
  return next;
}

function resolveTab(tab: SettingsTabId): SettingsTabId {
  return tab === "ai" ? "ai-models" : tab;
}

/** Full-viewport two-column Settings page. Changes auto-save (debounced) with a toast. */
export function SettingsShell({ onClose, initialTab = "general" }: Props) {
  const { t } = useTranslation();
  const { settings: stored } = useSettingsStore();
  const { saveSettings } = useSettings();
  const { pref: themePref, setPref: setThemePref } = useThemeStore();
  const [draft, setDraft] = useState<Settings>(stored);
  const [activeTab, setActiveTab] = useState<SettingsTabId>(
    resolveTab(initialTab)
  );
  const { toast } = useToast();
  const lastSyncedRef = useRef(JSON.stringify(stored));
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const flushPendingSave = () => {
    if (JSON.stringify(draftRef.current) === lastSyncedRef.current) return;
    const pending = sanitize(draftRef.current);
    const pendingSerialized = JSON.stringify(pending);
    if (pendingSerialized === lastSyncedRef.current) return;
    lastSyncedRef.current = pendingSerialized;
    useSettingsStore.getState().setSettings(pending);
    applyFontSettings(pending);
    void saveSettings(pending)
      .then((saved) => {
        lastSyncedRef.current = JSON.stringify(saved);
      })
      .catch((e) => {
        toast(`${t("settingsSavedFail")}: ${e}`, "error");
      });
  };

  const handleClose = () => {
    flushPendingSave();
    onClose();
  };

  useEffect(() => {
    setActiveTab(resolveTab(initialTab));
  }, [initialTab]);

  useEffect(() => {
    loadSavedConnections()
      .then((conns) => useConnectionStore.getState().setSavedConnections(conns))
      .catch((e) =>
        console.error("Failed to load connections in SettingsShell", e)
      );
  }, []);

  // Pick up outside changes (e.g. knowledge edited elsewhere), but not our own saves.
  useEffect(() => {
    const serialized = JSON.stringify(stored);
    if (serialized === lastSyncedRef.current) return;
    lastSyncedRef.current = serialized;
    setDraft(stored);
  }, [stored]);

  // Debounced auto-save whenever the draft diverges from what is stored.
  useEffect(() => {
    if (JSON.stringify(draft) === lastSyncedRef.current) return;
    const timer = setTimeout(async () => {
      const pending = sanitize(draftRef.current);
      const pendingSerialized = JSON.stringify(pending);
      if (pendingSerialized === lastSyncedRef.current) return;
      lastSyncedRef.current = pendingSerialized;
      try {
        const saved = await saveSettings(pending);
        lastSyncedRef.current = JSON.stringify(saved);
        toast(t("settingsSavedSuccess"), "success");
      } catch (e) {
        toast(`${t("settingsSavedFail")}: ${e}`, "error");
      }
    }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  // Live preview of font settings; saved values are restored on close.
  useEffect(() => {
    applyFontSettings(draft);
    // applyFontSettings reads exactly these fields; typing elsewhere must not re-apply fonts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    draft.system_font_size,
    draft.table_font_size,
    draft.editor_font_size,
    draft.desc_font_size,
    draft.ui_zoom,
    draft.system_font_family,
    draft.editor_font_family,
  ]);
  useEffect(
    () => () => {
      flushPendingSave();
      applyFontSettings(useSettingsStore.getState().settings);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) handleClose();
    };
    const onBeforeUnload = () => {
      flushPendingSave();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  const set = <K extends keyof Settings>(key: K, val: Settings[K]) =>
    setDraft((prev) => ({ ...prev, [key]: val }));

  const setAi = <K extends keyof Settings["ai"]>(
    key: K,
    val: Settings["ai"][K]
  ) => setDraft((prev) => ({ ...prev, ai: { ...prev.ai, [key]: val } }));

  const setEditor = <K extends keyof Settings["editor"]>(
    key: K,
    val: Settings["editor"][K]
  ) =>
    setDraft((prev) => ({ ...prev, editor: { ...prev.editor, [key]: val } }));

  const setQuery = <K extends keyof Settings["query"]>(
    key: K,
    val: Settings["query"][K]
  ) => setDraft((prev) => ({ ...prev, query: { ...prev.query, [key]: val } }));

  const setSecurity = <K extends keyof Settings["security"]>(
    key: K,
    val: Settings["security"][K]
  ) =>
    setDraft((prev) => ({
      ...prev,
      security: { ...prev.security, [key]: val },
    }));

  const navItem = (id: SettingsTabId, icon: string, label: string) => (
    <SidebarItem
      key={id}
      icon={icon}
      label={label}
      current={activeTab === id}
      onClick={() => setActiveTab(id)}
    />
  );

  const aiSection =
    activeTab === "ai-models"
      ? "models"
      : activeTab === "ai-knowledge"
        ? "knowledge"
        : "mcp";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("settingsTitle")}
      data-testid="settings-page"
      className="fixed inset-0 flex flex-col"
      style={{ zIndex: "var(--z-dialog)", background: "var(--canvas)" }}
    >
      <header
        className="flex shrink-0 items-center justify-between px-4"
        style={{
          height: "var(--toolbar-height)",
          borderBottom: "1px solid var(--separator)",
          background: "var(--surface)",
        }}
      >
        <h1 className="ed-t-headline" style={{ margin: 0 }}>
          {t("settingsTitle")}
        </h1>
        <Button variant="secondary" icon="x" onClick={handleClose}>
          {t("stClose")}
        </Button>
      </header>

      <div className="ed-settings-body flex min-h-0 flex-1">
        <Sidebar label={t("stNavLabel")} className="ed-settings-sidebar shrink-0 overflow-y-auto">
          {navItem("general", "settings", t("stNavGeneral"))}
          {navItem("editor", "terminal", t("stNavEditor"))}
          <SectionLabel>{t("stNavAi")}</SectionLabel>
          {navItem("ai-models", "sparkles", t("stNavModels"))}
          {navItem("ai-knowledge", "bot", t("stNavKnowledge"))}
          {navItem("ai-mcp", "plug", t("stNavPrivacyMcp"))}
          <SectionLabel>{t("stNavSystem")}</SectionLabel>
          {navItem("security", "key", t("stNavSecurity"))}
          {navItem("audit", "history", t("stNavAudit"))}
        </Sidebar>

        <div className="ed-drawer-host min-w-0 flex-1">
          <main className="h-full overflow-y-auto">
            {activeTab === "general" && (
              <GeneralSettingsTab
                draft={draft}
                setDraft={setDraft}
                set={set}
                themePref={themePref}
                setThemePref={setThemePref}
              />
            )}
            {activeTab === "editor" && (
              <EditorSettingsTab
                draft={draft}
                setEditor={setEditor}
                setQuery={setQuery}
              />
            )}
            {(activeTab === "ai-models" ||
              activeTab === "ai-knowledge" ||
              activeTab === "ai-mcp") && (
              <AiMcpSettingsTab
                section={aiSection}
                draft={draft}
                setDraft={setDraft}
                set={set}
                setAi={setAi}
              />
            )}
            {activeTab === "security" && (
              <SecuritySettingsTab draft={draft} setSecurity={setSecurity} />
            )}
            {activeTab === "audit" && <AuditSettingsTab />}
          </main>
        </div>
      </div>
    </div>
  );
}
