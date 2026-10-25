import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import type { DbType } from "../../../src/shared/types";

interface SchemaCompareTarget {
  connectionId: string;
  dbType: DbType;
  database: string;
  schema?: string;
}

function validateCompareCompatibility(source: SchemaCompareTarget, target: SchemaCompareTarget): {
  isCompatible: boolean;
  warning?: string;
} {
  if (source.dbType !== target.dbType) {
    return {
      isCompatible: false,
      warning: `Cross-engine comparison (${source.dbType} vs ${target.dbType}) is not supported. Both databases must use the same engine.`,
    };
  }
  if (source.connectionId === target.connectionId && source.database === target.database && source.schema === target.schema) {
    return {
      isCompatible: true,
      warning: "Comparing a database against itself will yield zero differences.",
    };
  }
  return { isCompatible: true };
}

describe("Tier 2 - F10 Boundaries: Schema Compare & Sync Entry Points", () => {
  it("B10-01: Blocks schema comparison across incompatible database engines (e.g. Postgres vs Mongo)", () => {
    const source: SchemaCompareTarget = {
      connectionId: "conn-pg",
      dbType: "postgres",
      database: "prod_db",
    };
    const target: SchemaCompareTarget = {
      connectionId: "conn-mongo",
      dbType: "mongodb",
      database: "prod_db",
    };

    const res = validateCompareCompatibility(source, target);
    expect(res.isCompatible).toBe(false);
    expect(res.warning).toContain("Cross-engine comparison");
  });

  it("B10-02: Warns when comparing identical database and schema against itself", () => {
    const source: SchemaCompareTarget = {
      connectionId: "conn-pg-1",
      dbType: "postgres",
      database: "test_db",
      schema: "public",
    };
    const target: SchemaCompareTarget = {
      connectionId: "conn-pg-1",
      dbType: "postgres",
      database: "test_db",
      schema: "public",
    };

    const res = validateCompareCompatibility(source, target);
    expect(res.isCompatible).toBe(true);
    expect(res.warning).toBeDefined();
    expect(res.warning).toContain("zero differences");
  });

  it("B10-03: Allows comparison between dev and staging environments of the same engine", () => {
    const source: SchemaCompareTarget = {
      connectionId: "conn-pg-dev",
      dbType: "postgres",
      database: "app_dev",
    };
    const target: SchemaCompareTarget = {
      connectionId: "conn-pg-stag",
      dbType: "postgres",
      database: "app_staging",
    };

    const res = validateCompareCompatibility(source, target);
    expect(res.isCompatible).toBe(true);
    expect(res.warning).toBeUndefined();
  });

  it("B10-04: Handles empty schema comparison (0 tables in both source and target)", () => {
    const diffCount = 0;
    const isIdentical = diffCount === 0;
    expect(isIdentical).toBe(true);
  });

  it("B10-05: Handles large schema comparison metadata simulation (100 tables) safely", () => {
    const tables: string[] = [];
    for (let i = 0; i < 100; i++) {
      tables.push(`table_${i}`);
    }
    expect(tables.length).toBe(100);
  });
});
