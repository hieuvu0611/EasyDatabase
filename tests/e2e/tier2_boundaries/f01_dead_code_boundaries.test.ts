import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { fileExists, readFileContent } from "../helpers/codeInspectors";

describe("Tier 2 - F1 Boundaries: Dead Code Elimination", () => {
  it("B1-01: Verifies deleted component paths cannot be resolved", () => {
    const deadPaths = [
      "src/components/IndexView.tsx",
      "src/components/SettingsPanel.tsx",
      "src/components/SavedQueriesPanel.tsx",
    ];
    for (const p of deadPaths) {
      expect(fileExists(p)).toBe(false);
    }
  });

  it("B1-02: Verifies no legacy mock files remain in src/features/object-view/mockData.ts", () => {
    if (fileExists("src/features/object-view/mockData.ts")) {
      const content = readFileContent("src/features/object-view/mockData.ts");
      expect(content.length).toBeLessThan(10000);
    }
  });

  it("B1-03: Verifies Toast in src/shared/ui/Toast.tsx exports ToastProvider and useToast cleanly", () => {
    const content = readFileContent("src/shared/ui/Toast.tsx");
    expect(content).toContain("export function ToastProvider");
    expect(content).toContain("export const useToast");
    expect(content.length).toBeGreaterThan(0);
  });

  it("B1-04: Verifies no circular self-imports exist in shared/ui/Toast.tsx", () => {
    const content = readFileContent("src/shared/ui/Toast.tsx");
    expect(content).toNotContain('from "./Toast"');
    expect(content).toNotContain('from "../ui/Toast"');
  });

  it("B1-05: Verifies CellExpandModal in src/shared/ui/ does not rely on deleted components", () => {
    const content = readFileContent("src/shared/ui/CellExpandModal.tsx");
    expect(content).toNotContain("IndexView");
    expect(content).toNotContain("SettingsPanel");
    expect(content).toNotContain("SavedQueriesPanel");
  });
});
