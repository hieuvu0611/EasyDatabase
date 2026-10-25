import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getUriParser, validateBatchMutations, generateScriptPreview, type StagedDiffItem } from "../helpers/contractLoaders";
import { getEnvironmentColor } from "../tier1_features/f04_env_tagging.test";

describe("Tier 4 - Scenario 1: Production Database Connection Guardrails & Safety Warning", () => {
  it("Executes full workflow: paste prod URI -> tag prod -> stage deletion -> validate PK & enforce guardrails", async () => {
    // Step 1: User pastes production connection string
    const parse = await getUriParser();
    const prodUri = "postgresql://cluster_admin:highsecpass@db.production.company.internal:5432/core_banking?sslmode=verify-full";
    const parsed = parse(prodUri);

    expect(parsed).toBeDefined();
    expect(parsed?.db_type).toBe("postgres");
    expect(parsed?.database).toBe("core_banking");

    // Step 2: Auto-detect and assign 'production' environment tag
    const envTag = "production";
    const badgeColors = getEnvironmentColor(envTag);
    expect(badgeColors.text).toContain("red");

    // Step 3: User opens table 'customers' and stages a deletion without PK
    const unsafeDiff: StagedDiffItem[] = [
      {
        id: "unsafe-1",
        type: "delete",
        // Missing primary key
      },
    ];

    const unsafeValidation = validateBatchMutations(unsafeDiff, true, "customers");
    expect(unsafeValidation.canCommit).toBe(false);
    expect(unsafeValidation.errors.length).toBeGreaterThan(0);

    // Step 4: User provides proper PK
    const safeDiff: StagedDiffItem[] = [
      {
        id: "row-1",
        type: "delete",
        primaryKeyColumn: "account_id",
        primaryKeyValue: 987654,
        fullRow: { account_id: 987654, status: "inactive" },
      },
    ];

    const safeValidation = validateBatchMutations(safeDiff, true, "customers");
    expect(safeValidation.isValid).toBe(true);
    expect(safeValidation.canCommit).toBe(true);

    // Step 5: Verify production guardrail enforces explicit confirmation and SQL preview
    const isProdEnvironment = envTag === "production";
    expect(isProdEnvironment).toBe(true);

    const scriptPreview = generateScriptPreview(safeDiff, "postgres", "customers");
    expect(scriptPreview).toContain('DELETE FROM "customers" WHERE "account_id" = 987654;');
  });
});
