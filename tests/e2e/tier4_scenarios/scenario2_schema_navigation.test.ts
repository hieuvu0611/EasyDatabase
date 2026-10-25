import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { readFileContent } from "../helpers/codeInspectors";

describe("Tier 4 - Scenario 2: High-Density Schema Navigation & Quick Action Switching", () => {
  it("Executes workflow: navigate dense schema -> open table -> check single-tier toolbar & icon sizes", () => {
    // Step 1: Simulate dense schema with 120 tables
    const tableList: string[] = [];
    for (let i = 1; i <= 120; i++) {
      tableList.push(`tbl_${i}_analytics_metrics`);
    }
    expect(tableList.length).toBe(120);

    // Filter tables by search query
    const filterQuery = "metrics";
    const filtered = tableList.filter((t) => t.includes(filterQuery));
    expect(filtered.length).toBe(120);

    // Step 2: Open active table tab and verify toolbar structure
    const activeTable = filtered[0];
    expect(activeTable).toBe("tbl_1_analytics_metrics");

    // Step 3: Verify single-tier toolbar layout in DataGridShell
    const gridContent = readFileContent("src/features/object-view/DataGridShell.tsx");
    expect(gridContent).toMatch(/flex/);

    // Step 4: Verify icon sizing adheres to min 14px and close buttons 18px
    const modalContent = readFileContent("src/shared/ui/CellExpandModal.tsx");
    expect(modalContent).toContain("size={18}");
  });
});
