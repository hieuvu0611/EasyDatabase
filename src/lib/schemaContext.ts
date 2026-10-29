import { describeTable } from "../features/explorer/schemaApi";
import { currentEgressPolicy, filterAllowedTables } from "./egressPolicy";

const MAX_TABLES = 50;

/**
 * Build a compact schema context string for AI prompts.
 * Loads column info for up to MAX_TABLES tables in parallel.
 *
 * PRIVACY: Only schema metadata (table/column names + types) — no row data.
 * Tables blocked by the egress policy are dropped before any metadata is read.
 */
export async function buildSchemaContext(
  connId: string,
  allTableNames: string[],
  namespace?: string
): Promise<string> {
  const tableNames = filterAllowedTables(currentEgressPolicy(), allTableNames, (n) => n);
  const capped = tableNames.slice(0, MAX_TABLES);
  const overflow = tableNames.length - MAX_TABLES;

  const lines = await Promise.all(
    capped.map(async (table) => {
      try {
        const cols = await (namespace ? describeTable(connId, table, namespace) : describeTable(connId, table));
        const colParts = cols.map((c) => {
          let s = `${c.name} ${c.data_type}`;
          if (c.is_pk) s += " [PK]";
          else if (!c.nullable) s += " NOT NULL";
          return s;
        });
        return `- ${table} (${colParts.join(", ")})`;
      } catch {
        return `- ${table}`;
      }
    })
  );

  const body = lines.join("\n");
  return overflow > 0 ? `${body}\n... (${overflow} more tables not shown)` : body;
}

/** "Tables: a, b" context from names only, honouring the egress policy. Empty when nothing is allowed. */
export function buildTableListContext(tableNames: string[]): string {
  const allowed = filterAllowedTables(currentEgressPolicy(), tableNames, (n) => n);
  return allowed.length > 0 ? `Tables: ${allowed.join(", ")}` : "";
}
