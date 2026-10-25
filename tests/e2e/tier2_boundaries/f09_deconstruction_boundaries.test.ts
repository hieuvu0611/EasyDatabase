import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { countFileLines, fileExists, getAllTsFiles, SRC_DIR } from "../helpers/codeInspectors";

describe("Tier 2 - F9 Boundaries: Monolithic Component Deconstruction", () => {
  it("B9-01: Verifies line count of all shared/ui files is strictly below 400 lines", () => {
    const uiFiles = [
      "src/shared/ui/Button.tsx",
      "src/shared/ui/IconButton.tsx",
      "src/shared/ui/Input.tsx",
      "src/shared/ui/Select.tsx",
      "src/shared/ui/Tabs.tsx",
      "src/shared/ui/Toast.tsx",
      "src/shared/ui/CellExpandModal.tsx",
    ];

    for (const relPath of uiFiles) {
      if (fileExists(relPath)) {
        const lines = countFileLines(relPath);
        expect(lines).toBeLessThan(400);
      }
    }
  });

  it("B9-02: Verifies no zero-length or empty source files exist in shared/ui", () => {
    const uiFiles = [
      "src/shared/ui/Button.tsx",
      "src/shared/ui/Input.tsx",
      "src/shared/ui/Toast.tsx",
      "src/shared/ui/CellExpandModal.tsx",
    ];

    for (const relPath of uiFiles) {
      if (fileExists(relPath)) {
        const lines = countFileLines(relPath);
        expect(lines).toBeGreaterThan(5);
      }
    }
  });

  it("B9-03: Verifies ConnectionDialogShell.tsx line count is well under 500 lines", () => {
    const lines = countFileLines("src/features/connection/ConnectionDialogShell.tsx");
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThan(500);
  });

  it("B9-04: Verifies codebase contains no single source file exceeding 2,000 lines", () => {
    const allFiles = getAllTsFiles(SRC_DIR);
    for (const file of allFiles) {
      const rel = file.replace(SRC_DIR, "src");
      const lines = countFileLines(rel);
      expect(lines).toBeLessThan(2000);
    }
  });

  it("B9-05: Verifies feature directory structure contains clean module separations", () => {
    expect(fileExists("src/features/connection")).toBe(true);
    expect(fileExists("src/features/explorer")).toBe(true);
    expect(fileExists("src/features/object-view")).toBe(true);
  });
});
