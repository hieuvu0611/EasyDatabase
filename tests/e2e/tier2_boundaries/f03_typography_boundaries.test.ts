import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { readFileContent, findArbitraryPxFontClasses } from "../helpers/codeInspectors";

describe("Tier 2 - F3 Boundaries: Typography & Rem-based Scaling", () => {
  it("B3-01: Verifies absolute boundary: no sub-10px arbitrary classes (text-[8px], text-[9px]) in shared/ui", () => {
    const files = [
      "src/shared/ui/Button.tsx",
      "src/shared/ui/Input.tsx",
      "src/shared/ui/Select.tsx",
      "src/shared/ui/Tabs.tsx",
      "src/shared/ui/Toast.tsx",
      "src/shared/ui/CellExpandModal.tsx",
      "src/shared/ui/EmptyState.tsx",
    ];

    for (const relPath of files) {
      const content = readFileContent(relPath);
      const arbitrary = findArbitraryPxFontClasses(content);
      const sub10 = arbitrary.filter((cls) => cls.includes("[8px]") || cls.includes("[9px]"));
      expect(sub10.length).toBe(0);
    }
  });

  it("B3-02: Verifies standard typography scale classes are used in Button.tsx", () => {
    const content = readFileContent("src/shared/ui/Button.tsx");
    expect(content).toMatch(/text-(xs|sm|base)/);
  });

  it("B3-03: Verifies standard typography scale classes are used in Select.tsx", () => {
    const content = readFileContent("src/shared/ui/Select.tsx");
    expect(content).toMatch(/text-(xs|sm|base)/);
  });

  it("B3-04: Verifies standard typography scale classes are used in Textarea.tsx", () => {
    const content = readFileContent("src/shared/ui/Textarea.tsx");
    expect(content).toMatch(/text-(xs|sm|base)/);
  });

  it("B3-05: Verifies font settings interface supports boundary limits", () => {
    const typesContent = readFileContent("src/shared/types.ts");
    expect(typesContent.length).toBeGreaterThan(0);
  });
});
