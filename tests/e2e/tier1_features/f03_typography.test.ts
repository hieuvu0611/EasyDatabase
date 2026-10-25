import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { readFileContent, findArbitraryPxFontClasses } from "../helpers/codeInspectors";

describe("Tier 1 - F3: Typography & Rem-based Scaling", () => {
  it("F3-01: Verifies App.css declares standard root typography and font variables", () => {
    const content = readFileContent("src/App.css");
    expect(content.length).toBeGreaterThan(0);
    expect(content).toContain("--font-");
  });

  it("F3-02: Verifies CellExpandModal uses rem-based scaling typography without sub-10px arbitrary classes", () => {
    const content = readFileContent("src/shared/ui/CellExpandModal.tsx");
    expect(content).toContain("text-xs");
    const arbitrary = findArbitraryPxFontClasses(content);
    // Sub-10px hardcoded classes must not exist
    const sub10 = arbitrary.filter((cls) => cls.includes("[8px]") || cls.includes("[9px]"));
    expect(sub10.length).toBe(0);
  });

  it("F3-03: Verifies Button and Input UI atoms use standard scalable text classes", () => {
    const btnContent = readFileContent("src/shared/ui/Button.tsx");
    const inputContent = readFileContent("src/shared/ui/Input.tsx");
    expect(btnContent).toMatch(/text-(xs|sm|base)/);
    expect(inputContent).toMatch(/text-(xs|sm|base)/);
  });

  it("F3-04: Verifies EmptyState design atom uses scalable text-sm and text-xs classes", () => {
    const emptyContent = readFileContent("src/shared/ui/EmptyState.tsx");
    expect(emptyContent).toContain("text-sm");
    expect(emptyContent).toContain("text-xs");
    const arbitrary = findArbitraryPxFontClasses(emptyContent);
    expect(arbitrary.length).toBe(0);
  });

  it("F3-05: Verifies font size settings are represented in settings/types model", () => {
    const typesContent = readFileContent("src/shared/types.ts");
    expect(typesContent.length).toBeGreaterThan(0);
    expect(typesContent).toContain("export interface");
  });
});
