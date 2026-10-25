import type { Settings } from "../../stores/settingsStore";

export type FontSettings = Pick<
  Settings,
  | "system_font_size"
  | "table_font_size"
  | "editor_font_size"
  | "desc_font_size"
  | "ui_zoom"
  | "system_font_family"
  | "editor_font_family"
>;

export const SYSTEM_SIZE = { min: 9, max: 24, fallback: 12 };
export const TABLE_SIZE = { min: 9, max: 24, fallback: 12 };
export const EDITOR_SIZE = { min: 9, max: 32, fallback: 14 };
export const DESC_SIZE = { min: 8, max: 24, fallback: 11 };
export const UI_ZOOM = { min: 70, max: 200, fallback: 100, step: 10 };

function clampSize(value: number | undefined, range: { min: number; max: number; fallback: number }): number {
  const size = Number(value);
  const valid = !isNaN(size) && size >= range.min && size <= range.max;
  return valid ? size : range.fallback;
}

export function uiZoomPercent(value: number | undefined): number {
  return clampSize(value, UI_ZOOM);
}

export function uiZoomScale(value: number | undefined): number {
  return uiZoomPercent(value) / 100;
}

export function stepUiZoom(current: number | undefined, deltaSteps: number): number {
  const base = uiZoomPercent(current);
  const next = Math.round((base + deltaSteps * UI_ZOOM.step) / UI_ZOOM.step) * UI_ZOOM.step;
  return Math.min(UI_ZOOM.max, Math.max(UI_ZOOM.min, next));
}

/** The root font size in px that `applyFontSettings` writes for a `system_font_size` and `ui_zoom` setting. */
export function systemFontPx(value: number, zoom?: number): number {
  const raw = clampSize(value, SYSTEM_SIZE) * uiZoomScale(zoom);
  return Math.round(raw * 100) / 100;
}

/** The table font size in px that `applyFontSettings` writes for a `table_font_size` and `ui_zoom` setting. */
export function tableFontPx(value: number | undefined, zoom?: number): number {
  const raw = clampSize(value, TABLE_SIZE) * uiZoomScale(zoom);
  return Math.round(raw * 100) / 100;
}

export function editorFontPx(value: number, zoom?: number): number {
  const raw = clampSize(value, EDITOR_SIZE) * uiZoomScale(zoom);
  return Math.round(raw * 100) / 100;
}

export function descFontPx(value: number, zoom?: number): number {
  const raw = clampSize(value, DESC_SIZE) * uiZoomScale(zoom);
  return Math.round(raw * 100) / 100;
}

function setOrRemove(root: HTMLElement, prop: string, value: string) {
  if (value) root.style.setProperty(prop, value);
  else root.style.removeProperty(prop);
}

/** Writes font settings onto <html> as inline styles / CSS variables. */
export function applyFontSettings(s: FontSettings) {
  const root = document.documentElement;
  const sysPx = systemFontPx(s.system_font_size, s.ui_zoom);
  const tblPx = tableFontPx(s.table_font_size, s.ui_zoom);
  const edPx = editorFontPx(s.editor_font_size, s.ui_zoom);
  const dscPx = descFontPx(s.desc_font_size, s.ui_zoom);
  const scale = uiZoomScale(s.ui_zoom);

  root.style.fontSize = `${sysPx}px`;
  root.style.setProperty("--system-font-size", `${sysPx}px`);
  root.style.setProperty("--table-font-size", `${tblPx}px`);
  root.style.setProperty("--editor-font-size", `${edPx}px`);
  root.style.setProperty("--desc-font-size", `${dscPx}px`);
  root.style.setProperty("--ui-zoom", String(scale));
  root.style.fontFamily = s.system_font_family || "";
  setOrRemove(root, "--font-sans", s.system_font_family);
  setOrRemove(root, "--font-mono", s.editor_font_family);
}

/** Older builds saved family names that don't match the bundled @fontsource fonts. */
const LEGACY_FAMILIES: Record<string, string> = {
  "Inter, system-ui, sans-serif": "'Inter Variable', system-ui, sans-serif",
  "Roboto, sans-serif": "'Roboto Variable', system-ui, sans-serif",
  "JetBrains Mono, monospace": "'JetBrains Mono Variable', monospace",
  "Fira Code, monospace": "'Fira Code Variable', monospace",
  "Source Code Pro, monospace": "'Source Code Pro Variable', monospace",
};

export function migrateFontFamilies<T extends FontSettings>(s: T): T {
  return {
    ...s,
    system_font_family: LEGACY_FAMILIES[s.system_font_family] ?? s.system_font_family,
    editor_font_family: LEGACY_FAMILIES[s.editor_font_family] ?? s.editor_font_family,
  };
}
