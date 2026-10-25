import { describe, it, expect } from "vitest";
import { generatePrismaCode, toPrismaModelName } from "./ddlGenerator";
import type { DbSchema } from "./erStore";

describe("toPrismaModelName", () => {
  it("converts snake_case table names to PascalCase", () => {
    expect(toPrismaModelName("action_logs")).toBe("ActionLogs");
    expect(toPrismaModelName("users")).toBe("Users");
    expect(toPrismaModelName("order-items")).toBe("OrderItems");
  });

  it("prefixes names that start with a digit", () => {
    expect(toPrismaModelName("2fa_codes")).toBe("Model2faCodes");
  });
});

describe("generatePrismaCode", () => {
  const schema: DbSchema = {
    tables: {
      action_logs: {
        name: "action_logs",
        columns: [
          { name: "id", data_type: "INT", nullable: false, is_pk: true },
        ],
        foreignKeys: [],
        indexes: [],
      },
    },
  } as unknown as DbSchema;

  it("emits a PascalCase model with @@map to the original table name", () => {
    const code = generatePrismaCode(schema, "postgres");
    expect(code).toContain("model ActionLogs {");
    expect(code).not.toContain("model Action_logs");
    expect(code).toContain('@@map("action_logs")');
  });
});
