import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { validateBatchMutations, generateScriptPreview, getDbErrorParser, type StagedDiffItem } from "../helpers/contractLoaders";

describe("Tier 4 - Scenario 3: Batch Data Refactoring with Diff Verification & Commit", () => {
  it("Executes workflow: inline edits -> stage 3 rows -> diff review modal -> script preview -> handle constraint error", async () => {
    // Step 1: User edits 3 rows in data grid
    const diffs: StagedDiffItem[] = [
      {
        id: "pk-1",
        type: "update",
        primaryKeyColumn: "user_id",
        primaryKeyValue: 1,
        changes: { status: { oldValue: "inactive", newValue: "active" } },
      },
      {
        id: "pk-2",
        type: "update",
        primaryKeyColumn: "user_id",
        primaryKeyValue: 2,
        changes: { email: { oldValue: "old2@test.com", newValue: "dup@test.com" } },
      },
      {
        id: "pk-3",
        type: "insert",
        fullRow: { user_id: 3, email: "new3@test.com", status: "active" },
      },
    ];

    // Step 2: Validate batch mutations
    const validation = validateBatchMutations(diffs, true, "app_users");
    expect(validation.isValid).toBe(true);
    expect(validation.canCommit).toBe(true);
    expect(validation.summary.total).toBe(3);

    // Step 3: Generate SQL Preview
    const preview = generateScriptPreview(diffs, "postgres", "app_users");
    expect(preview).toContain('UPDATE "app_users" SET "status" = \'active\' WHERE "user_id" = 1;');
    expect(preview).toContain('INSERT INTO "app_users" ("user_id", "email", "status") VALUES (3, \'new3@test.com\', \'active\');');

    // Step 4: Simulate backend throwing a duplicate key constraint error on row 2
    const parse = await getDbErrorParser();
    const rawError = 'ERROR: duplicate key value violates unique constraint "app_users_email_key"';
    const parsedError = parse(rawError, "postgres");

    expect(parsedError.category).toBe("constraint");
    expect(parsedError.userMessageFallback).toMatch(/constraint/i);
    expect(parsedError.actionableHintFallback).toMatch(/duplicate|constraint/i);
  });
});
