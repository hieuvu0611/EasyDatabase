import type { ColumnInfo } from "../../shared/types";

/**
 * Columns the user can map file fields onto. A flexible-schema collection (MongoDB) only reports
 * fields seen in sampled documents (just `_id` when empty), so every source field is a valid target too.
 */
export function importTargetColumns(dbColumns: ColumnInfo[], headers: string[], isFlexibleSchema: boolean): ColumnInfo[] {
  if (!isFlexibleSchema) return dbColumns;
  const known = new Set(dbColumns.map((c) => c.name));
  const extra = headers
    .filter((h) => !known.has(h))
    .map((name): ColumnInfo => ({ name, data_type: "", nullable: true, is_pk: false }));
  return [...dbColumns, ...extra];
}

/** Map each target to the header with the same name (case-insensitive); keep existing choices otherwise. */
export function autoMapColumns(
  targets: ColumnInfo[],
  headers: string[],
  current: Record<string, string>,
): Record<string, string> {
  return targets.reduce<Record<string, string>>(
    (next, col) => {
      const match = headers.find((h) => h.toLowerCase() === col.name.toLowerCase());
      return match ? { ...next, [col.name]: match } : next;
    },
    { ...current },
  );
}
