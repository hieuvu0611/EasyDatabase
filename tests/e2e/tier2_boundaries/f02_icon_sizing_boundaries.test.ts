import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { readFileContent } from "../helpers/codeInspectors";

describe("Tier 2 - F2 Boundaries: Icon Sizing Standards", () => {
  it("B2-01: Verifies close button icon in CellExpandModal strictly equals 18px", () => {
    const content = readFileContent("src/shared/ui/CellExpandModal.tsx");
    const closeBtnMatch = content.match(/<X\s+size=\{([0-9]+)\}/);
    expect(closeBtnMatch).toBeDefined();
    if (closeBtnMatch) {
      const size = parseInt(closeBtnMatch[1], 10);
      expect(size).toBe(18);
    }
  });

  it("B2-02: Verifies close button icon in ConnectionDialogShell strictly equals 18px", () => {
    const content = readFileContent("src/features/connection/ConnectionDialogShell.tsx");
    const match = content.match(/<X\s+size=\{([0-9]+)\}/);
    expect(match).toBeDefined();
    if (match) {
      const size = parseInt(match[1], 10);
      expect(size).toBe(18);
    }
  });

  it("B2-03: Verifies IconButton component size property defaults within 15-17px boundary", () => {
    const content = readFileContent("src/shared/ui/IconButton.tsx");
    // Look for default size parameter
    const match = content.match(/size\s*=\s*(\d+)/);
    expect(match).toBeDefined();
    if (match) {
      const size = parseInt(match[1], 10);
      expect(size >= 15 && size <= 17).toBe(true);
    }
  });

  it("B2-04: Verifies no Lucide icons under 14px are rendered in shared/ui/Toast.tsx", () => {
    const content = readFileContent("src/shared/ui/Toast.tsx");
    const matches = content.matchAll(/size=\{([0-9]+)\}/g);
    for (const m of matches) {
      const size = parseInt(m[1], 10);
      expect(size).toBeGreaterThanOrEqual(14);
    }
  });

  it("B2-05: Verifies Button.tsx icon size conventions", () => {
    const content = readFileContent("src/shared/ui/Button.tsx");
    const matches = content.matchAll(/size=\{([0-9]+)\}/g);
    for (const m of matches) {
      const size = parseInt(m[1], 10);
      expect(size).toBeGreaterThanOrEqual(14);
    }
  });
});
