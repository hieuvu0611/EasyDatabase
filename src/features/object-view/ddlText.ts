import type { ColumnInfo, ForeignKeyInfo, IndexInfo } from "../../shared/types";
import { quoteIdent } from "./filter/filterUtils";

const RAW_CREATE_INDEX = /^CREATE\s+(UNIQUE\s+)?INDEX\b/i;
const PRIMARY_INDEX = /(^PRIMARY$)|(_pkey$)/i;

/** The CREATE INDEX statement of an index: the engine's own definition when it has one, else synthesized. */
export function indexDdl(table: string, ix: IndexInfo, engine?: string): string {
  const raw = ix.definition || (RAW_CREATE_INDEX.test(ix.columns.trim()) ? ix.columns : undefined);
  if (raw) return raw.trim().endsWith(";") ? raw.trim() : `${raw.trim()};`;
  const cols = indexColumns(ix)
    .map((c) => quoteIdent(c, engine))
    .join(", ");
  return `CREATE ${ix.is_unique ? "UNIQUE " : ""}INDEX ${quoteIdent(ix.name, engine)} ON ${quoteIdent(table, engine)} (${cols});`;
}

/** Column names of an index. Postgres hands back the whole CREATE INDEX text, so parse the column list out of it. */
export function indexColumns(ix: IndexInfo): string[] {
  const text = ix.columns.trim();
  if (RAW_CREATE_INDEX.test(text)) {
    const start = text.indexOf("(");
    const end = text.lastIndexOf(")");
    if (start < 0 || end <= start) return [];
    return text
      .slice(start + 1, end)
      .split(",")
      .map((c) => c.trim().replace(/^["`]|["`]$/g, ""))
      .filter(Boolean);
  }
  return text
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
}

export function isPrimaryIndex(ix: IndexInfo): boolean {
  return PRIMARY_INDEX.test(ix.name);
}

/**
 * Approximate DDL from column metadata plus the indexes / foreign keys already loaded for the
 * Indexes and Structure views (a true server-side dump is a later slice).
 */
export function buildCreateTableDdl(
  table: string,
  cols: ColumnInfo[],
  engine?: string,
  indexes: IndexInfo[] = [],
  foreignKeys: ForeignKeyInfo[] = [],
): string {
  const pkCols = cols.filter((c) => c.is_pk);
  const compositePk = pkCols.length > 1;
  const colLines = cols.map(
    (c) =>
      `  ${quoteIdent(c.name, engine)} ${c.data_type}${c.is_pk && !compositePk ? " PRIMARY KEY" : ""}${c.nullable ? "" : " NOT NULL"}`,
  );
  if (compositePk) {
    colLines.push(`  PRIMARY KEY (${pkCols.map((c) => quoteIdent(c.name, engine)).join(", ")})`);
  }
  const body = colLines.join(",\n");
  const create = `CREATE TABLE ${quoteIdent(table, engine)} (\n${body}\n);`;
  const fkLines = foreignKeys.map((fk) => {
    const own = fk.columns.split(",").map((c) => quoteIdent(c.trim(), engine)).join(", ");
    const ref = fk.referenced_columns.split(",").map((c) => quoteIdent(c.trim(), engine)).join(", ");
    const actions = [fk.on_update && `ON UPDATE ${fk.on_update}`, fk.on_delete && `ON DELETE ${fk.on_delete}`]
      .filter(Boolean)
      .join(" ");
    return `ALTER TABLE ${quoteIdent(table, engine)} ADD CONSTRAINT ${quoteIdent(fk.name, engine)} FOREIGN KEY (${own}) REFERENCES ${quoteIdent(fk.referenced_table, engine)} (${ref})${actions ? ` ${actions}` : ""};`;
  });
  const indexLines = indexes.filter((ix) => !isPrimaryIndex(ix)).map((ix) => indexDdl(table, ix, engine));
  return [create, ...fkLines, ...indexLines].join("\n\n");
}
