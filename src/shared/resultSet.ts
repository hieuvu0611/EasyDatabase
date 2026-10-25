import type { QueryResult, Row } from "./types";

/** Column name → position of its first occurrence in `columns`. */
export type ColumnIndex = ReadonlyMap<string, number>;

export function buildColumnIndex(columns: readonly string[]): ColumnIndex {
  const index = new Map<string, number>();
  columns.forEach((name, i) => {
    if (!index.has(name)) index.set(name, i);
  });
  return index;
}

export function cellAt(row: Row | undefined, i: number): unknown {
  return row?.[i];
}

export function cellByName(row: Row | undefined, index: ColumnIndex, name: string): unknown {
  const i = index.get(name);
  return i === undefined ? undefined : cellAt(row, i);
}

/** Object keys for `columns`, suffixing duplicates (`id`, `id_2`) so no cell is lost. */
export function uniqueColumnKeys(columns: readonly string[]): string[] {
  const used = new Set<string>();
  return columns.map((name) => {
    let key = name;
    for (let n = 2; used.has(key); n += 1) key = `${name}_${n}`;
    used.add(key);
    return key;
  });
}

export function rowToObject(keys: readonly string[], row: Row): Record<string, unknown> {
  return Object.fromEntries(keys.map((key, i) => [key, row[i]]));
}

/** Rows as objects, for views that genuinely need documents (DocumentView, JSON copy/text). */
export function rowsToObjects(result: Pick<QueryResult, "columns" | "rows">): Record<string, unknown>[] {
  const keys = uniqueColumnKeys(result.columns);
  return result.rows.map((row) => rowToObject(keys, row));
}

export function objectToRow(columns: readonly string[], obj: Record<string, unknown>): Row {
  return columns.map((name) => obj[name]);
}

/** New result with one cell replaced; appends the column (null-padded) when it is new. */
export function withCellUpdated(
  result: QueryResult,
  rowIndex: number,
  column: string,
  value: unknown
): QueryResult {
  const col = buildColumnIndex(result.columns).get(column);
  if (col === undefined) {
    return {
      ...result,
      columns: [...result.columns, column],
      rows: result.rows.map((row, r) => [...row, r === rowIndex ? value : null]),
    };
  }
  return {
    ...result,
    rows: result.rows.map((row, r) =>
      r === rowIndex ? row.map((cell, c) => (c === col ? value : cell)) : row
    ),
  };
}

function csvField(value: unknown): string {
  const str =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
  return `"${str.replace(/"/g, '""').replace(/\n/g, " ").replace(/\r/g, "")}"`;
}

/** CSV with an unquoted header row and quoted, single-line fields. */
export function toCsv(columns: readonly string[], rows: readonly Row[]): string {
  const body = rows.map((row) => columns.map((_, i) => csvField(row[i])).join(","));
  return [columns.join(","), ...body].join("\n");
}
