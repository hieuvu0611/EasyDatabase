import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { fileExists, readFileContent } from "../helpers/codeInspectors";

describe("Tier 1 - F1: Dead Code Elimination & Components Cleanup", () => {
  it("F1-01: Verifies src/components/IndexView.tsx is eliminated", () => {
    const exists = fileExists("src/components/IndexView.tsx");
    expect(exists).toBe(false);
  });

  it("F1-02: Verifies src/components/SettingsPanel.tsx is eliminated", () => {
    const exists = fileExists("src/components/SettingsPanel.tsx");
    expect(exists).toBe(false);
  });

  it("F1-03: Verifies src/components/SavedQueriesPanel.tsx is eliminated", () => {
    const exists = fileExists("src/components/SavedQueriesPanel.tsx");
    expect(exists).toBe(false);
  });

  it("F1-04: Verifies Toast.tsx exists in src/shared/ui/ and defines toast exports", () => {
    const exists = fileExists("src/shared/ui/Toast.tsx");
    expect(exists).toBe(true);
    const content = readFileContent("src/shared/ui/Toast.tsx");
    expect(content).toContain("useToast");
    expect(content).toContain("ToastProvider");
  });

  it("F1-05: Verifies design system atoms are present in src/shared/ui/", () => {
    expect(fileExists("src/shared/ui/Button.tsx")).toBe(true);
    expect(fileExists("src/shared/ui/Tabs.tsx")).toBe(true);
    expect(fileExists("src/shared/ui/CellExpandModal.tsx")).toBe(true);
  });

  it("F1-06: Verifies CellExpandModal supports user resizability and minimum constraints", () => {
    const content = readFileContent("src/shared/ui/CellExpandModal.tsx");
    expect(content).toContain("resize");
    expect(content).toContain("min-w-");
  });
});
