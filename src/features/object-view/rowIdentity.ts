import { cellByName, type ColumnIndex } from "../../shared/resultSet";
import type { ColumnInfo, DeleteRowInput, Row, UpdateRowInput } from "../../shared/types";

export function getPrimaryKeyColumns(
  columns: Iterable<ColumnInfo>,
  fallbackPrimaryKey?: string | null,
): string[] {
  const pks: string[] = [];
  for (const col of columns) {
    if (col.is_pk) pks.push(col.name);
  }
  if (pks.length > 0) return pks;
  return fallbackPrimaryKey ? [fallbackPrimaryKey] : [];
}

/**
 * Extracts a row's primary-key token for `stagedDeletions`:
 * - Single PK: returns the raw cell value.
 * - Composite PK: returns a deterministic JSON array string of the key values in `primaryKeys` order.
 * - Keyless table or missing PK cell: returns `undefined`.
 */
export function extractRowDeletionKey(
  row: Row,
  columnIndex: ColumnIndex,
  primaryKeys: readonly string[],
): unknown {
  if (primaryKeys.length === 0) return undefined;
  if (primaryKeys.length === 1) {
    return cellByName(row, columnIndex, primaryKeys[0]);
  }
  const values: unknown[] = [];
  for (const col of primaryKeys) {
    const val = cellByName(row, columnIndex, col);
    if (val === undefined || val === null) return undefined;
    values.push(val);
  }
  return JSON.stringify(values);
}

export function buildRowUpdateInput(
  table: string,
  namespace: string | undefined,
  row: Row,
  columnIndex: ColumnIndex,
  primaryKeys: readonly string[],
  values: Record<string, unknown>,
  expected?: Record<string, unknown>,
): UpdateRowInput {
  if (primaryKeys.length > 1) {
    const pkValues = primaryKeys.map((col) => cellByName(row, columnIndex, col));
    return {
      table,
      namespace,
      pk_column: primaryKeys[0],
      pk_value: pkValues[0],
      pk_columns: [...primaryKeys],
      pk_values: pkValues,
      values,
      ...(expected ? { expected } : {}),
    };
  }
  const pkCol = primaryKeys[0] ?? "";
  return {
    table,
    namespace,
    pk_column: pkCol,
    pk_value: cellByName(row, columnIndex, pkCol),
    values,
    ...(expected ? { expected } : {}),
  };
}

export function buildRowDeleteInput(
  table: string,
  namespace: string | undefined,
  deletionKey: unknown,
  primaryKeys: readonly string[],
): DeleteRowInput {
  if (primaryKeys.length > 1) {
    let pkValues: unknown[] = [];
    if (Array.isArray(deletionKey)) {
      pkValues = deletionKey;
    } else if (typeof deletionKey === "string") {
      try {
        const parsed = JSON.parse(deletionKey);
        if (Array.isArray(parsed)) pkValues = parsed;
      } catch {
        pkValues = [deletionKey];
      }
    }
    return {
      table,
      namespace,
      pk_column: primaryKeys[0],
      pk_value: pkValues[0],
      pk_columns: [...primaryKeys],
      pk_values: pkValues,
    };
  }
  return {
    table,
    namespace,
    pk_column: primaryKeys[0] ?? "",
    pk_value: deletionKey,
  };
}
