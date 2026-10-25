import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import {
  validateBatchMutations,
  generateScriptPreview,
  type StagedDiffItem,
} from "../helpers/contractLoaders";

describe("Tier 1 - F8: Batch Mutation Review Modal & PK Validation", () => {
  it("F8-01: Verifies validation succeeds when all mutations have valid PK and table has PK", () => {
    const diffs: StagedDiffItem[] = [
      {
        id: "row-1",
        type: "update",
        primaryKeyColumn: "id",
        primaryKeyValue: 101,
        changes: { status: { oldValue: "pending", newValue: "active" } },
      },
      {
        id: "row-2",
        type: "insert",
        fullRow: { id: 102, status: "pending", name: "Alice" },
      },
      {
        id: "row-3",
        type: "delete",
        primaryKeyColumn: "id",
        primaryKeyValue: 99,
        fullRow: { id: 99, status: "archived" },
      },
    ];

    const validation = validateBatchMutations(diffs, true, "users");
    expect(validation.isValid).toBe(true);
    expect(validation.canCommit).toBe(true);
    expect(validation.errors.length).toBe(0);
    expect(validation.summary.total).toBe(3);
    expect(validation.summary.inserts).toBe(1);
    expect(validation.summary.updates).toBe(1);
    expect(validation.summary.deletes).toBe(1);
  });

  it("F8-02: Verifies validation blocks commit when table lacks a primary key", () => {
    const diffs: StagedDiffItem[] = [
      {
        id: "row-1",
        type: "update",
        changes: { description: { oldValue: "old", newValue: "new" } },
      },
    ];

    const validation = validateBatchMutations(diffs, false, "audit_events");
    expect(validation.isValid).toBe(false);
    expect(validation.canCommit).toBe(false);
    expect(validation.errors.length).toBeGreaterThan(0);
    expect(validation.errors[0]).toContain("does not have a primary key");
  });

  it("F8-03: Verifies validation blocks commit if an individual update row is missing a primary key value", () => {
    const diffs: StagedDiffItem[] = [
      {
        id: "orphan-row",
        type: "update",
        primaryKeyColumn: "id",
        primaryKeyValue: undefined,
        changes: { name: { oldValue: "A", newValue: "B" } },
      },
    ];

    const validation = validateBatchMutations(diffs, true, "customers");
    expect(validation.isValid).toBe(false);
    expect(validation.canCommit).toBe(false);
    expect(validation.errors.some((e) => e.includes("missing a primary key value"))).toBe(true);
  });

  it("F8-04: Verifies SQL script generation for relational engines (Postgres/MySQL)", () => {
    const diffs: StagedDiffItem[] = [
      {
        id: "1",
        type: "update",
        primaryKeyColumn: "id",
        primaryKeyValue: 42,
        changes: { email: { oldValue: "old@x.com", newValue: "new@x.com" } },
      },
      {
        id: "2",
        type: "delete",
        primaryKeyColumn: "id",
        primaryKeyValue: 99,
      },
    ];

    const script = generateScriptPreview(diffs, "postgres", "users");
    expect(script).toContain('UPDATE "users" SET "email" = \'new@x.com\' WHERE "id" = 42;');
    expect(script).toContain('DELETE FROM "users" WHERE "id" = 99;');
  });

  it("F8-05: Verifies MQL script generation for MongoDB collections", () => {
    const diffs: StagedDiffItem[] = [
      {
        id: "mongo-doc-1",
        type: "update",
        primaryKeyColumn: "_id",
        primaryKeyValue: "507f1f77bcf86cd799439011",
        changes: { age: { oldValue: 25, newValue: 26 } },
      },
      {
        id: "mongo-doc-2",
        type: "delete",
        primaryKeyColumn: "_id",
        primaryKeyValue: "507f191e810c19729de860ea",
      },
    ];

    const script = generateScriptPreview(diffs, "mongodb", "profiles");
    expect(script).toContain("db.profiles.updateOne");
    expect(script).toContain("507f1f77bcf86cd799439011");
    expect(script).toContain("db.profiles.deleteOne");
  });
});
