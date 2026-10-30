import { describe, it, expect } from "vitest";
import { generatePrismaCode, generateSql, toPrismaModelName } from "./ddlGenerator";
import type { DbSchema } from "./erStore";

describe("generateSql identifier quoting", () => {
  it.each([
    ["postgres", '"x"; DROP TABLE users; --"', '"""x""; DROP TABLE users; --"""'],
    ["mysql", '`x`; DROP TABLE users; --`', '```x``; DROP TABLE users; --```'],
  ] as const)("escapes every delimiter for %s", (dialect, name, quoted) => {
    const sql = generateSql({ tablesToCreate: [], tablesToDrop: [name], tablesToAlter: [] }, dialect);
    expect(sql).toContain(`DROP TABLE ${quoted}`);
  });

  it("rejects injected types and foreign key actions", () => {
    const table = {
      name: "items", indexes: [], foreignKeys: [],
      columns: [{ name: "value", data_type: "VARCHAR(255); DROP TABLE users; --", nullable: true, is_pk: false }],
    };
    const diff = { tablesToCreate: [table], tablesToDrop: [], tablesToAlter: [] };
    expect(() => generateSql(diff, "postgres")).toThrow("Unsupported SQL data type");
    const unsafeForeignKey = {
      name: "fk", columns: "value", referenced_table: "users", referenced_columns: "id",
      on_update: "CASCADE; DROP TABLE users", on_delete: null,
    };
    expect(() => generateSql({ ...diff, tablesToCreate: [{ ...table, columns: [{ ...table.columns[0], data_type: "numeric(10, 2)" }], foreignKeys: [unsafeForeignKey] }] }, "postgres"))
      .toThrow("Unsupported foreign key action");
  });

  it("does not cascade table drops", () => {
    const sql = generateSql({ tablesToCreate: [], tablesToDrop: ["users"], tablesToAlter: [] }, "postgres");
    expect(sql).toBe('DROP TABLE "users";');
  });

  it("renders composite primary keys as one table constraint", () => {
    const column = { data_type: "integer", nullable: false, is_pk: true };
    const sql = generateSql({ tablesToCreate: [{ name: "pairs", columns: [{ ...column, name: "a" }, { ...column, name: "b" }], foreignKeys: [], indexes: [] }], tablesToDrop: [], tablesToAlter: [] }, "postgres");
    expect(sql).toContain('PRIMARY KEY ("a", "b")');
    expect(sql.match(/PRIMARY KEY/g)).toHaveLength(1);
  });

  it("accepts built-in types with digits and MySQL unsigned modifiers", () => {
    const table = { name: "measurements", foreignKeys: [], indexes: [], columns: [
      { name: "value", data_type: "float8", nullable: false, is_pk: false },
    ] };
    const diff = { tablesToCreate: [table], tablesToDrop: [], tablesToAlter: [] };
    expect(generateSql(diff, "postgres")).toContain('"value" FLOAT8');
    expect(generateSql({ ...diff, tablesToCreate: [{ ...table, columns: [{ ...table.columns[0], data_type: "bigint unsigned" }] }] }, "mysql")).toContain("BIGINT UNSIGNED");
  });

  it("accepts PostgreSQL precision time and timestamp types with time zone modifiers", () => {
    const types = [
      ["timestamp(3) without time zone", "TIMESTAMP(3) WITHOUT TIME ZONE"],
      ["timestamp(6) with time zone", "TIMESTAMP(6) WITH TIME ZONE"],
      ["time(6) with time zone", "TIME(6) WITH TIME ZONE"],
      ["time(0) without time zone", "TIME(0) WITHOUT TIME ZONE"],
      ["timestamp(3) with time zone[]", "TIMESTAMP(3) WITH TIME ZONE[]"],
    ] as const;

    for (const [rawType, expectedType] of types) {
      const col = { name: "created_at", data_type: rawType, nullable: false, is_pk: false };
      const createSql = generateSql(
        {
          tablesToCreate: [{ name: "events", columns: [col], foreignKeys: [], indexes: [] }],
          tablesToDrop: [],
          tablesToAlter: [],
        },
        "postgres",
      );
      expect(createSql).toContain(`"created_at" ${expectedType} NOT NULL`);

      const alterSql = generateSql(
        {
          tablesToCreate: [],
          tablesToDrop: [],
          tablesToAlter: [
            {
              tableName: "events",
              columnsToAdd: [{ ...col, name: "added_at" }],
              columnsToDrop: [],
              columnsToModify: [
                {
                  columnName: "created_at",
                  from: col,
                  to: { ...col, nullable: true },
                },
              ],
              foreignKeysToAdd: [],
              foreignKeysToDrop: [],
            },
          ],
        },
        "postgres",
      );
      expect(alterSql).toContain(`ALTER TABLE "events" ADD COLUMN "added_at" ${expectedType} NOT NULL;`);
      expect(alterSql).toContain(`ALTER TABLE "events" ALTER COLUMN "created_at" TYPE ${expectedType};`);
      expect(alterSql).toContain('ALTER TABLE "events" ALTER COLUMN "created_at" DROP NOT NULL;');
    }
  });
});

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
