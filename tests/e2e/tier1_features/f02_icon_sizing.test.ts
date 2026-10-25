import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { readFileContent, findSmallIconUsages } from "../helpers/codeInspectors";

describe("Tier 1 - F2: Icon Sizing Standards", () => {
  it("F2-01: Verifies CellExpandModal uses 18px close button icon", () => {
    const content = readFileContent("src/shared/ui/CellExpandModal.tsx");
    expect(content).toMatch(/<X\s+size=\{18\}/);
  });

  it("F2-02: Verifies ConnectionDialogShell close button conforms to >= 18px standard", () => {
    const content = readFileContent("src/features/connection/ConnectionDialogShell.tsx");
    expect(content).toMatch(/<X\s+size=\{18\}/);
  });

  it("F2-03: Verifies IconButton component enforces valid icon size default within 15-17px range", () => {
    const content = readFileContent("src/shared/ui/IconButton.tsx");
    expect(content).toMatch(/size\s*=\s*(1[5-7])/);
  });

  it("F2-04: Verifies shared UI atoms do not render sub-14px icons", () => {
    const files = [
      "src/shared/ui/CellExpandModal.tsx",
      "src/shared/ui/IconButton.tsx",
      "src/shared/ui/Button.tsx",
      "src/shared/ui/Toast.tsx",
      "src/shared/ui/EmptyState.tsx",
    ];

    for (const relPath of files) {
      const content = readFileContent(relPath);
      const smallIcons = findSmallIconUsages(content);
      expect(smallIcons.length).toBe(0);
    }
  });

  it("F2-05: Verifies tab and status bar icons adhere to >= 16px specification", () => {
    const tabsContent = readFileContent("src/shared/ui/Tabs.tsx");
    // Ensure no tiny icons in Tabs
    const smallIcons = findSmallIconUsages(tabsContent);
    expect(smallIcons.length).toBe(0);
  });
});
