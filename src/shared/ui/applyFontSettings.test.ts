import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyFontSettings,
  descFontPx,
  editorFontPx,
  stepUiZoom,
  systemFontPx,
  tableFontPx,
  uiZoomPercent,
  uiZoomScale,
} from "./applyFontSettings";
import { changeAppZoom, handleAppZoomKeyDown } from "../../hooks/useSettings";
import { DEFAULT_SETTINGS, useSettingsStore } from "../../stores/settingsStore";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue({}),
}));

describe("applyFontSettings & UI zoom scaling", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      loaded: true,
    });
    document.documentElement.removeAttribute("style");
  });

  it("calculates scaled pixel sizes from font settings and ui_zoom", () => {
    expect(systemFontPx(12, 100)).toBe(12);
    expect(systemFontPx(12, 120)).toBe(14.4);
    expect(tableFontPx(13, 100)).toBe(13);
    expect(tableFontPx(14, 150)).toBe(21);
    expect(editorFontPx(14, 150)).toBe(21);
    expect(descFontPx(11, 80)).toBe(8.8);

    // Clamping out-of-range values to fallback
    expect(systemFontPx(5, 100)).toBe(12);
    expect(tableFontPx(50, 100)).toBe(12);
    expect(uiZoomPercent(500)).toBe(100);
    expect(uiZoomScale(130)).toBe(1.3);
  });

  it("steps UI zoom within [70, 200] bounds", () => {
    expect(stepUiZoom(100, 1)).toBe(110);
    expect(stepUiZoom(100, -1)).toBe(90);
    expect(stepUiZoom(200, 1)).toBe(200);
    expect(stepUiZoom(70, -1)).toBe(70);
  });

  it("writes CSS variables and root fontSize to <html> when applyFontSettings is called", () => {
    applyFontSettings({
      system_font_size: 14,
      table_font_size: 15,
      editor_font_size: 16,
      desc_font_size: 12,
      ui_zoom: 125,
      system_font_family: "'Inter Variable', system-ui, sans-serif",
      editor_font_family: "'JetBrains Mono Variable', monospace",
    });

    const root = document.documentElement;
    expect(root.style.fontSize).toBe("17.5px");
    expect(root.style.getPropertyValue("--system-font-size")).toBe("17.5px");
    expect(root.style.getPropertyValue("--table-font-size")).toBe("18.75px");
    expect(root.style.getPropertyValue("--editor-font-size")).toBe("20px");
    expect(root.style.getPropertyValue("--desc-font-size")).toBe("15px");
    expect(root.style.getPropertyValue("--ui-zoom")).toBe("1.25");
    expect(root.style.getPropertyValue("--font-sans")).toBe(
      "'Inter Variable', system-ui, sans-serif"
    );
    expect(root.style.getPropertyValue("--font-mono")).toBe(
      "'JetBrains Mono Variable', monospace"
    );
  });

  it("updates store and root CSS variables on changeAppZoom and keyboard shortcuts (Cmd/Ctrl + +, -, 0)", () => {
    expect(useSettingsStore.getState().settings.ui_zoom).toBe(100);

    // Cmd + "=" (standard keyboard shortcut for Cmd + +)
    const zoomInEvent = new KeyboardEvent("keydown", {
      key: "=",
      code: "Equal",
      metaKey: true,
      cancelable: true,
    });
    const handledIn = handleAppZoomKeyDown(zoomInEvent);
    expect(handledIn).toBe(true);
    expect(zoomInEvent.defaultPrevented).toBe(true);
    expect(useSettingsStore.getState().settings.ui_zoom).toBe(110);
    expect(
      document.documentElement.style.getPropertyValue("--system-font-size")
    ).toBe("13.2px");

    // Ctrl + "-" (zoom out)
    const zoomOutEvent = new KeyboardEvent("keydown", {
      key: "-",
      code: "Minus",
      ctrlKey: true,
      cancelable: true,
    });
    expect(handleAppZoomKeyDown(zoomOutEvent)).toBe(true);
    expect(useSettingsStore.getState().settings.ui_zoom).toBe(100);

    // Direct zoom to 140% then Cmd + "0" to reset
    changeAppZoom(140);
    expect(useSettingsStore.getState().settings.ui_zoom).toBe(140);
    expect(
      document.documentElement.style.getPropertyValue("--system-font-size")
    ).toBe("16.8px");

    const resetEvent = new KeyboardEvent("keydown", {
      key: "0",
      code: "Digit0",
      metaKey: true,
      cancelable: true,
    });
    expect(handleAppZoomKeyDown(resetEvent)).toBe(true);
    expect(useSettingsStore.getState().settings.ui_zoom).toBe(100);
    expect(
      document.documentElement.style.getPropertyValue("--system-font-size")
    ).toBe("12px");
  });

  it("ensures tokens.css and ds.css do not contain hardcoded pixel font-size declarations", () => {
    const tokensCss = readFileSync(
      resolve(__dirname, "../ds/tokens.css"),
      "utf-8"
    );
    const dsCss = readFileSync(resolve(__dirname, "../ds/ds.css"), "utf-8");

    // Match direct `font-size: 13px` style declarations (excluding var(--..., 12px) fallbacks)
    const hardcodedFontSizeRegex = /font-size:\s*\d+(\.\d+)?px\b/g;
    expect(tokensCss.match(hardcodedFontSizeRegex)).toBeNull();
    expect(dsCss.match(hardcodedFontSizeRegex)).toBeNull();
  });
});
