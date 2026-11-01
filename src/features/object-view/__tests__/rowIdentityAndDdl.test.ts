import { describe, expect, it } from "vitest";
import { buildColumnIndex } from "../../../shared/resultSet";
import type { ColumnInfo, Row } from "../../../shared/types";
import {
  buildRowDeleteInput,
  buildRowUpdateInput,
  extractRowDeletionKey,
  getPrimaryKeyColumns,
} from "../rowIdentity";
import { buildCreateTableDdl } from "../ddlText";
import { useCatalogStore } from "../../command-palette/catalogStore";

describe("rowIdentity", () => {
  const singlePkCols: ColumnInfo[] = [
    { name: "id", data_type: "integer", nullable: false, is_pk: true },
    { name: "email", data_type: "text", nullable: false, is_pk: false },
  ];

  const compositePkCols: ColumnInfo[] = [
    { name: "tenant_id", data_type: "integer", nullable: false, is_pk: true },
    { name: "user_id", data_type: "integer", nullable: false, is_pk: true },
    { name: "role", data_type: "text", nullable: false, is_pk: false },
  ];

  const keylessCols: ColumnInfo[] = [
    { name: "event", data_type: "text", nullable: false, is_pk: false },
    { name: "payload", data_type: "jsonb", nullable: true, is_pk: false },
  ];

  it("extracts primary key columns in table structure order", () => {
    expect(getPrimaryKeyColumns(singlePkCols)).toEqual(["id"]);
    expect(getPrimaryKeyColumns(compositePkCols)).toEqual(["tenant_id", "user_id"]);
    expect(getPrimaryKeyColumns(keylessCols)).toEqual([]);
    expect(getPrimaryKeyColumns(keylessCols, "_id")).toEqual(["_id"]);
  });

  it("builds update and delete payloads for composite primary key rows", () => {
    const columnIndex = buildColumnIndex(["tenant_id", "user_id", "role"]);
    const row: Row = [7, 42, "admin"];

    const deletionKey = extractRowDeletionKey(row, columnIndex, ["tenant_id", "user_id"]);
    expect(deletionKey).toBe("[7,42]");

    const updateInput = buildRowUpdateInput(
      "memberships",
      "public",
      row,
      columnIndex,
      ["tenant_id", "user_id"],
      { role: "owner" },
      { role: "admin" },
    );
    expect(updateInput).toEqual({
      table: "memberships",
      namespace: "public",
      pk_column: "tenant_id",
      pk_value: 7,
      pk_columns: ["tenant_id", "user_id"],
      pk_values: [7, 42],
      values: { role: "owner" },
      expected: { role: "admin" },
    });

    const deleteInput = buildRowDeleteInput("memberships", "public", deletionKey, [
      "tenant_id",
      "user_id",
    ]);
    expect(deleteInput).toEqual({
      table: "memberships",
      namespace: "public",
      pk_column: "tenant_id",
      pk_value: 7,
      pk_columns: ["tenant_id", "user_id"],
      pk_values: [7, 42],
    });
  });

  it("returns undefined deletion key when table has no primary key or a PK column is missing", () => {
    const columnIndex = buildColumnIndex(["tenant_id", "role"]);
    const row: Row = [7, "admin"];

    expect(extractRowDeletionKey(row, columnIndex, [])).toBeUndefined();
    expect(extractRowDeletionKey(row, columnIndex, ["tenant_id", "user_id"])).toBeUndefined();
  });
});

describe("buildCreateTableDdl", () => {
  it("renders inline PRIMARY KEY for single-column PK and table-level PRIMARY KEY for composite PK", () => {
    const singleDdl = buildCreateTableDdl(
      "users",
      [
        { name: "id", data_type: "integer", nullable: false, is_pk: true },
        { name: "name", data_type: "text", nullable: false, is_pk: false },
      ],
      "postgres",
    );
    expect(singleDdl).toContain('"id" integer PRIMARY KEY NOT NULL');
    expect(singleDdl).not.toContain("PRIMARY KEY (");

    const compositeDdl = buildCreateTableDdl(
      "memberships",
      [
        { name: "tenant_id", data_type: "integer", nullable: false, is_pk: true },
        { name: "user_id", data_type: "integer", nullable: false, is_pk: true },
        { name: "role", data_type: "text", nullable: false, is_pk: false },
      ],
      "postgres",
    );
    expect(compositeDdl).not.toContain('"tenant_id" integer PRIMARY KEY');
    expect(compositeDdl).toContain('PRIMARY KEY ("tenant_id", "user_id")');
  });
});

describe("useCatalogStore.evict", () => {
  it("removes cached catalog snapshots for a disconnected connection", () => {
    useCatalogStore.setState({
      snapshots: {
        "conn-1": { status: "ready", entries: [], error: null, fetchedAt: 1000 },
        "conn-2": { status: "ready", entries: [], error: null, fetchedAt: 2000 },
      },
    });
    useCatalogStore.getState().evict("conn-1");
    expect(useCatalogStore.getState().snapshots["conn-1"]).toBeUndefined();
    expect(useCatalogStore.getState().snapshots["conn-2"]).toBeDefined();
  });
});
