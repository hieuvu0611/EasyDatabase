import type { Settings } from "../../stores/settingsStore";
import { Button, FormField, Input, SegmentedControl, Select, Switch } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { BackupDirSetting } from "../checkpoint/BackupDirSetting";
import { S3Setting } from "../cloud/S3Setting";
import { useUpdaterStore } from "../updater/updaterStore";
import { SettingsGroup, SettingsPage } from "./SettingsSection";

interface GeneralSettingsTabProps {
  draft: Settings;
  setDraft: React.Dispatch<React.SetStateAction<Settings>>;
  set: <K extends keyof Settings>(key: K, val: Settings[K]) => void;
  themePref: "light" | "dark" | "system";
  setThemePref: (pref: "light" | "dark" | "system") => void;
}

type ThemePref = GeneralSettingsTabProps["themePref"];

const SYSTEM_FONTS = [
  { value: "'Inter Variable', system-ui, sans-serif", label: "Inter" },
  { value: "'Roboto Variable', system-ui, sans-serif", label: "Roboto" },
  {
    value: "-apple-system, BlinkMacSystemFont, sans-serif",
    label: "SF Pro / macOS Default",
  },
  { value: "'Segoe UI', sans-serif", label: "Segoe UI" },
];

const MONO_FONTS = [
  { value: "'JetBrains Mono Variable', monospace", label: "JetBrains Mono" },
  { value: "'Fira Code Variable', monospace", label: "Fira Code" },
  { value: "SF Mono, Menlo, monospace", label: "SF Mono / Menlo" },
  { value: "Consolas, monospace", label: "Consolas" },
  { value: "'Source Code Pro Variable', monospace", label: "Source Code Pro" },
];

export function GeneralSettingsTab({
  draft,
  setDraft,
  set,
  themePref,
  setThemePref,
}: GeneralSettingsTabProps) {
  const { t } = useTranslation();
  const updaterStatus = useUpdaterStore((s) => s.status);
  const currentVersion = useUpdaterStore((s) => s.currentVersion);
  const availableUpdate = useUpdaterStore((s) => s.available);
  const updaterError = useUpdaterStore((s) => s.error);
  const lastCheckedAt = useUpdaterStore((s) => s.lastCheckedAt);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const openUpdateModal = useUpdaterStore((s) => s.openModal);

  const isCheckingOrBusy =
    updaterStatus === "checking" ||
    updaterStatus === "downloading" ||
    updaterStatus === "installing";

  const statusText = (() => {
    if (updaterStatus === "checking") return t("stCheckingUpdates");
    if (updaterStatus === "up-to-date") {
      return t("stUpToDate").replace("{version}", currentVersion);
    }
    if (updaterStatus === "available" && availableUpdate) {
      return t("stUpdateAvailableBadge").replace("{version}", availableUpdate.version);
    }
    if (updaterStatus === "ready" && availableUpdate) {
      return t("stUpdateReadyBadge").replace("{version}", availableUpdate.version);
    }
    if (updaterStatus === "unconfigured") return t("stUpdateUnconfigured");
    if (updaterStatus === "error" && updaterError) return updaterError;
    if (lastCheckedAt) {
      return t("stUpdateLastChecked").replace(
        "{time}",
        new Date(lastCheckedAt).toLocaleTimeString()
      );
    }
    return null;
  })();

  return (
    <SettingsPage title={t("generalSettingsTab")} description={t("stGeneralDesc")}>
      <SettingsGroup title={t("stAppearance")}>
        <FormField label={t("themeLabel")}>
          <div className="w-fit max-w-full">
            <SegmentedControl
              label={t("themeLabel")}
              value={themePref}
              onChange={(v) => setThemePref(v as ThemePref)}
              options={[
                { value: "light", label: t("themeLight"), icon: "sun" },
                { value: "dark", label: t("themeDark"), icon: "moon" },
                { value: "system", label: t("themeSystem"), icon: "monitor" },
              ]}
            />
          </div>
        </FormField>
        <FormField label={t("languageLabel")}>
          <div className="max-w-[240px]">
            <Select
              value={draft.language || "en"}
              onChange={(e) => set("language", e.target.value as "en" | "vi")}
              options={[
                { value: "en", label: t("languageEn") },
                { value: "vi", label: t("languageVi") },
              ]}
            />
          </div>
        </FormField>
      </SettingsGroup>

      <SettingsGroup title={t("stTypography")}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <FormField label={t("systemFontSizeLabel")} hint="9–24 px">
            <Input
              type="number"
              className="w-28"
              min={9}
              max={24}
              value={draft.system_font_size || 12}
              onChange={(e) => set("system_font_size", Number(e.target.value))}
            />
          </FormField>
          <FormField label={t("tableFontSizeLabel")} hint="9–24 px">
            <Input
              type="number"
              className="w-28"
              min={9}
              max={24}
              value={draft.table_font_size ?? 12}
              onChange={(e) => set("table_font_size", Number(e.target.value))}
            />
          </FormField>
          <FormField label={t("consoleFontSizeLabel")} hint="9–32 px">
            <Input
              type="number"
              className="w-28"
              min={9}
              max={32}
              value={draft.editor_font_size || 14}
              onChange={(e) => set("editor_font_size", Number(e.target.value))}
            />
          </FormField>
          <FormField label={t("descFontSizeLabel")} hint="8–24 px">
            <Input
              type="number"
              className="w-28"
              min={8}
              max={24}
              value={draft.desc_font_size || 11}
              onChange={(e) => set("desc_font_size", Number(e.target.value))}
            />
          </FormField>
          <FormField label={t("uiZoomLabel")} hint={t("uiZoomHint")}>
            <Input
              type="number"
              className="w-28"
              min={70}
              max={200}
              step={10}
              value={draft.ui_zoom ?? 100}
              onChange={(e) => set("ui_zoom", Number(e.target.value))}
            />
          </FormField>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label={t("systemFontFamilyLabel")}>
            <Select
              value={draft.system_font_family || ""}
              onChange={(e) => set("system_font_family", e.target.value)}
              options={[
                { value: "", label: t("defaultSystemFont") },
                ...SYSTEM_FONTS,
              ]}
            />
          </FormField>
          <FormField label={t("consoleFontFamilyLabel")}>
            <Select
              value={draft.editor_font_family || ""}
              onChange={(e) => set("editor_font_family", e.target.value)}
              options={[
                { value: "", label: t("defaultMonospaceFont") },
                ...MONO_FONTS,
              ]}
            />
          </FormField>
        </div>
      </SettingsGroup>

      <SettingsGroup title={t("stStorage")}>
        <BackupDirSetting
          value={draft.backup.default_dir}
          onChange={(dir) =>
            setDraft((prev) => ({
              ...prev,
              backup: { ...prev.backup, default_dir: dir },
            }))
          }
        />
        <S3Setting
          value={draft.backup.s3}
          onChange={(s3) =>
            setDraft((prev) => ({
              ...prev,
              backup: { ...prev.backup, s3 },
            }))
          }
        />
      </SettingsGroup>

      <SettingsGroup title={t("stUpdates")}>
        <Switch
          checked={draft.auto_check_updates ?? true}
          onChange={(next) => set("auto_check_updates", next)}
          label={t("stAutoCheckUpdates")}
          description={t("stAutoCheckUpdatesDesc")}
        />
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-col gap-0.5 text-xs">
            <span className="text-[var(--text-primary)]">
              {`${t("stCurrentVersion")}: v${currentVersion}`}
            </span>
            {statusText ? (
              <span
                className={
                  updaterStatus === "error"
                    ? "text-[var(--destructive-text)]"
                    : "text-[var(--text-secondary)]"
                }
              >
                {statusText}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {availableUpdate &&
            (updaterStatus === "available" || updaterStatus === "ready") ? (
              <Button variant="primary" size="sm" icon="download" onClick={openUpdateModal}>
                {t("stUpdateViewDetails")}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              icon="refresh"
              disabled={isCheckingOrBusy}
              onClick={() => void checkForUpdates({ silent: false })}
            >
              {updaterStatus === "checking" ? t("stCheckingUpdates") : t("stCheckForUpdates")}
            </Button>
          </div>
        </div>
      </SettingsGroup>
    </SettingsPage>
  );
}
