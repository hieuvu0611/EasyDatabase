import { describe, expect, it } from "vitest";
import type { ColumnInfo } from "../../shared/types";
import { autoMapColumns, importTargetColumns } from "./importColumns";

const col = (name: string, is_pk = false): ColumnInfo => ({ name, data_type: "string", nullable: true, is_pk });

describe("importTargetColumns", () => {
  it("adds file fields missing from a flexible-schema collection", () => {
    const targets = importTargetColumns([col("_id", true)], ["_id", "name", "age"], true);
    expect(targets.map((c) => c.name)).toEqual(["_id", "name", "age"]);
  });

  it("keeps only table columns for a fixed-schema table", () => {
    const targets = importTargetColumns([col("id", true)], ["id", "extra"], false);
    expect(targets.map((c) => c.name)).toEqual(["id"]);
  });
});

describe("autoMapColumns", () => {
  it("maps every target to the same-named header, case-insensitively", () => {
    const mapped = autoMapColumns([col("Name"), col("age"), col("email")], ["name", "AGE"], { email: "" });
    expect(mapped).toEqual({ Name: "name", age: "AGE", email: "" });
  });
});
