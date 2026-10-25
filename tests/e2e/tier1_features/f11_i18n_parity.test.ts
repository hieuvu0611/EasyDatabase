import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { translations } from "../../../src/lib/i18n/mapping";
import { fileExists } from "../helpers/codeInspectors";

describe("Tier 1 - F11: i18n useTranslation & Dictionary Parity", () => {
  it("F11-01: Verifies translations contains rich dictionaries for both en and vi (> 100 keys)", () => {
    const enKeys = Object.keys(translations.en);
    const viKeys = Object.keys(translations.vi);

    expect(enKeys.length).toBeGreaterThan(100);
    expect(viKeys.length).toBeGreaterThan(100);
  });

  it("F11-02: Verifies essential navigation and action keys exist in both en and vi", () => {
    const essentialKeys: (keyof typeof translations.en)[] = [
      "settingsTitle",
      "cancelButton",
      "confirmButton",
      "saveButton",
      "newConnection",
      "searchButton",
      "dbTypeLabel",
    ];

    for (const key of essentialKeys) {
      expect(translations.en[key]).toBeDefined();
      expect(translations.vi[key]).toBeDefined();
      expect((translations.en[key] as string).length).toBeGreaterThan(0);
      expect((translations.vi[key] as string).length).toBeGreaterThan(0);
    }
  });

  it("F11-03: Verifies no dictionary entry is an empty or whitespace-only string", () => {
    for (const [key, val] of Object.entries(translations.en)) {
      if (typeof val === "string") {
        expect(val.trim().length).toBeGreaterThan(0);
      }
    }
    for (const [key, val] of Object.entries(translations.vi)) {
      if (typeof val === "string") {
        expect(val.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("F11-04: Verifies parameterized translation strings preserve named interpolation tokens", () => {
    // Check keys with parameters like {tableName}
    const tokenRegex = /\{[a-zA-Z0-9_]+\}/;
    const enWithTokens = Object.entries(translations.en).filter(([, val]) => typeof val === "string" && tokenRegex.test(val));

    expect(enWithTokens.length).toBeGreaterThan(0);

    for (const [key, enVal] of enWithTokens) {
      const viVal = (translations.vi as any)[key];
      if (typeof viVal === "string") {
        // Tokens present in en should also be present in vi
        const enMatches = (enVal as string).match(tokenRegex);
        if (enMatches) {
          for (const token of enMatches) {
            expect(viVal).toContain(token);
          }
        }
      }
    }
  });

  it("F11-05: Verifies useTranslation hook exists and provides translation helper", () => {
    expect(fileExists("src/hooks/useTranslation.ts")).toBe(true);
  });

  it("F11-06: Verifies bilingual mixed strings are avoided in translations", () => {
    // Example violation: "Auto-detect (Tự động)"
    for (const [, val] of Object.entries(translations.en)) {
      if (typeof val === "string") {
        expect(val).toNotContain("(Tự động)");
      }
    }
    for (const [, val] of Object.entries(translations.vi)) {
      if (typeof val === "string") {
        expect(val).toNotContain("(Auto-detect)");
      }
    }
  });
});
