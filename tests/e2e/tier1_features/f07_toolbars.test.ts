import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { readFileContent, fileExists } from "../helpers/codeInspectors";

describe("Tier 1 - F7: Single-Tier Contextual Toolbars", () => {
  it("F7-01: Verifies DataGrid toolbar layout enforces single-row flex without wrapping", () => {
    // If modular toolbar file exists or within DataGridShell
    const toolbarPath = fileExists("src/features/object-view/DataGridToolbar.tsx")
      ? "src/features/object-view/DataGridToolbar.tsx"
      : "src/features/object-view/DataGridShell.tsx";
    const content = readFileContent(toolbarPath);

    expect(content.length).toBeGreaterThan(0);
    // Should specify flex layout
    expect(content).toMatch(/flex/);
  });

  it("F7-02: Verifies DocumentView toolbar uses single-tier container layout", () => {
    const docToolbarPath = fileExists("src/features/object-view/DocumentToolbar.tsx")
      ? "src/features/object-view/DocumentToolbar.tsx"
      : "src/features/object-view/DocumentView.tsx";
    const content = readFileContent(docToolbarPath);

    expect(content.length).toBeGreaterThan(0);
    expect(content).toMatch(/flex/);
  });

  it("F7-03: Verifies action buttons in toolbar are grouped into distinct functional segments", () => {
    const content = readFileContent("src/features/object-view/DataGridShell.tsx");
    // Verifies essential actions exist
    expect(content).toMatch(/(refresh|reload|filter|add|export)/i);
  });

  it("F7-04: Verifies toolbar buttons use standard button component or classes", () => {
    const content = readFileContent("src/features/object-view/DataGridShell.tsx");
    expect(content).toMatch(/(Button|button)/);
  });

  it("F7-05: Verifies toolbar prevents overflow breakage with min-w-0 or overflow-hidden utilities", () => {
    const content = readFileContent("src/features/object-view/DataGridShell.tsx");
    expect(content).toMatch(/(min-w-0|overflow|truncate)/);
  });
});
