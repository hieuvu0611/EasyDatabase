import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { countFileLines, fileExists } from "../helpers/codeInspectors";

describe("Tier 1 - F9: Monolithic Component Deconstruction (<800 lines)", () => {
  it("F9-01: Verifies ConnectionDialogShell.tsx strictly complies with < 800 lines cap", () => {
    const lines = countFileLines("src/features/connection/ConnectionDialogShell.tsx");
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThan(800);
  });

  it("F9-02: Verifies Toast.tsx in shared/ui complies with < 800 lines cap", () => {
    const lines = countFileLines("src/shared/ui/Toast.tsx");
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThan(800);
  });

  it("F9-03: Verifies CellExpandModal.tsx in shared/ui complies with < 800 lines cap", () => {
    const lines = countFileLines("src/shared/ui/CellExpandModal.tsx");
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThan(800);
  });

  it("F9-04: Verifies design atoms in src/shared/ui/ are lean and focused (< 300 lines each)", () => {
    const atoms = [
      "src/shared/ui/Button.tsx",
      "src/shared/ui/Input.tsx",
      "src/shared/ui/Select.tsx",
      "src/shared/ui/Tabs.tsx",
      "src/shared/ui/Kbd.tsx",
      "src/shared/ui/EmptyState.tsx",
    ];

    for (const relPath of atoms) {
      if (fileExists(relPath)) {
        const lines = countFileLines(relPath);
        expect(lines).toBeLessThan(300);
      }
    }
  });

  it("F9-05: Verifies modular subcomponents exist or follow feature-based directory structure", () => {
    expect(fileExists("src/features/connection")).toBe(true);
    expect(fileExists("src/features/explorer")).toBe(true);
    expect(fileExists("src/features/object-view")).toBe(true);
    expect(fileExists("src/features/sql-console")).toBe(true);
  });
});
