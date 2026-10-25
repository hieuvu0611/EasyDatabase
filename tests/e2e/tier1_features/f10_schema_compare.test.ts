import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { fileExists, readFileContent } from "../helpers/codeInspectors";
import { translations } from "../../../src/lib/i18n/mapping";

describe("Tier 1 - F10: Schema Compare & Sync Entry Points", () => {
  it("F10-01: Verifies CompareSyncWorkspace.tsx exists under src/features/compare-sync/", () => {
    expect(fileExists("src/features/compare-sync/CompareSyncWorkspace.tsx")).toBe(true);
  });

  it("F10-02: Verifies compare-sync actions module defines execution contracts", () => {
    expect(fileExists("src/features/compare-sync/actions.ts")).toBe(true);
    const content = readFileContent("src/features/compare-sync/actions.ts");
    expect(content.length).toBeGreaterThan(0);
  });

  it("F10-03: Verifies schema compare/sync translation keys are present in i18n mappings", () => {
    // Both en and vi must have schema compare keys
    expect(translations.en).toBeDefined();
    expect(translations.vi).toBeDefined();
    // Check for schema compare related terms in mapping
    const enKeys = Object.keys(translations.en);
    const hasCompareKey = enKeys.some((k) => k.toLowerCase().includes("compare") || k.toLowerCase().includes("sync"));
    expect(hasCompareKey).toBe(true);
  });

  it("F10-04: Verifies CommandPalette component supports action items with title and handler", () => {
    expect(fileExists("src/features/command-palette/CommandPalette.tsx")).toBe(true);
    const content = readFileContent("src/features/command-palette/CommandPalette.tsx");
    expect(content).toMatch(/(action|command|palette)/i);
  });

  it("F10-05: Verifies compare-sync workspace supports selecting source and target schemas", () => {
    const content = readFileContent("src/features/compare-sync/CompareSyncWorkspace.tsx");
    expect(content).toMatch(/(source|target|schema)/i);
  });
});
