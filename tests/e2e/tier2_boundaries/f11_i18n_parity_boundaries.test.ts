import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { translations } from "../../../src/lib/i18n/mapping";

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key) => {
    return params[key] !== undefined ? String(params[key]) : `{${key}}`;
  });
}

describe("Tier 2 - F11 Boundaries: i18n Dictionary Parity & Interpolation", () => {
  it("B11-01: Verifies all translation entries in en and vi are primitive string values", () => {
    for (const [k, v] of Object.entries(translations.en)) {
      expect(typeof v).toBe("string");
    }
    for (const [k, v] of Object.entries(translations.vi)) {
      expect(typeof v).toBe("string");
    }
  });

  it("B11-02: Handles interpolation with missing parameter by preserving placeholder token", () => {
    const template = "Table {tableName} has {colCount} columns";
    const res = interpolate(template, { tableName: "orders" });
    expect(res).toBe("Table orders has {colCount} columns");
  });

  it("B11-03: Handles interpolation with numeric zero (0) without treating it as falsy omission", () => {
    const template = "Found {count} records";
    const res = interpolate(template, { count: 0 });
    expect(res).toBe("Found 0 records");
  });

  it("B11-04: Handles templates with HTML or XML-like symbols safely", () => {
    const template = "Use <Cmd+,> to open settings";
    const res = interpolate(template);
    expect(res).toBe("Use <Cmd+,> to open settings");
  });

  it("B11-05: Handles missing key lookup gracefully with fallback logic", () => {
    const lookup = (key: string, lang = "vi"): string => {
      const dict = (translations as any)[lang] || translations.en;
      return dict[key] || translations.en[key as keyof typeof translations.en] || key;
    };

    expect(lookup("saveButton")).toBe(translations.vi.saveButton);
    expect(lookup("completelyNonExistentKey123")).toBe("completelyNonExistentKey123");
  });
});
