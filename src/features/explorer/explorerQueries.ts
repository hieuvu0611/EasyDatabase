/** Statement builders for the explorer's "clear data" / "drop" row actions. Engine rendering stays in one place. */

const quoteIdent = (engine: string, ident: string) =>
  engine === "mysql" ? `\`${ident.replace(/`/g, "``")}\`` : `"${ident.replace(/"/g, '""')}"`;

const qualified = (engine: string, table: string, db?: string) =>
  engine === "postgres" && db ? `${quoteIdent(engine, db)}.${quoteIdent(engine, table)}` : quoteIdent(engine, table);

export function buildClearQuery(engine: string, table: string, db?: string): string {
  if (engine === "mongodb") return `db.${table}.deleteMany({})`;
  if (engine === "redis") return `DEL ${table}`;
  return `DELETE FROM ${qualified(engine, table, db)}`;
}

export function buildDropQuery(engine: string, table: string, db?: string): string {
  if (engine === "mongodb") return `db.${table}.drop()`;
  if (engine === "redis") return `DEL ${table}`;
  return `DROP TABLE ${qualified(engine, table, db)}`;
}

/** Engines whose connection root lists databases/schemas before tables. */
export const hasDatabaseLevel = (engine: string) => engine === "mongodb" || engine === "postgres" || engine === "redis";
