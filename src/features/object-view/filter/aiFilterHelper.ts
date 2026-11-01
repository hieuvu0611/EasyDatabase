import { fixSqlError, generateFilters } from "../../sql-console/aiApi";
import type { ColumnInfo } from "../../../shared/types";
import { ejsonToMongoShell } from "../../../lib/mongoQueryParser";
import { formatColumnForSql, sanitizeFilter } from "./filterUtils";

interface AiFilterResultItem {
  column: string;
  operator: string;
  value: unknown;
}

export async function generateRawFiltersFromAi(
  prompt: string,
  columnsJson: string,
  isMongo: boolean,
): Promise<string> {
  return generateFilters(prompt.trim(), columnsJson, isMongo);
}

/**
 * Generates an SQL WHERE or MongoDB filter expression from natural language via AI.
 */
export async function generateSqlFilterFromAi(
  prompt: string,
  columns: ColumnInfo[],
  engine?: string
): Promise<string> {
  const columnsJson = JSON.stringify(
    columns.map((c) => ({ name: c.name, data_type: c.data_type || "text" }))
  );
  const isMongo = engine === "mongodb";

  const raw = await generateFilters(prompt.trim(), columnsJson, isMongo);

  if (isMongo) {
    try {
      const parsed = JSON.parse(raw);
      return ejsonToMongoShell(parsed);
    } catch {
      return raw.trim();
    }
  }

  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const parts = parsed.map((item: AiFilterResultItem) => {
        const col = formatColumnForSql(item.column, engine);
        const op = (item.operator || "=").toUpperCase();

        if (op === "IS NULL" || op === "IS NOT NULL") {
          return `${col} ${op}`;
        }

        const rawVal = item.value;
        const formattedVal =
          typeof rawVal === "number" || typeof rawVal === "boolean"
            ? String(rawVal)
            : `'${String(rawVal ?? "").replace(/'/g, "''")}'`;

        return `${col} ${op} ${formattedVal}`;
      });

      return parts.join(" AND ");
    }
  } catch {
    // If not JSON array, might be a raw SQL string returned directly by LLM
  }

  return sanitizeFilter(raw);
}

/**
 * Fixes an invalid filter using AI by passing the SQL snippet, Postgres error, and schema.
 */
export async function fixFilterErrorWithAi(
  invalidFilter: string,
  errorMessage: string,
  columns: ColumnInfo[],
  engine?: string
): Promise<string> {
  const schemaContext =
    `Database Engine: ${engine || "postgresql"}\nTable Columns:\n` +
    columns.map((c) => `- ${c.name} (${c.data_type || "text"})`).join("\n");

  const fullSql = `SELECT * FROM table WHERE ${invalidFilter}`;

  const fixed = await fixSqlError(fullSql, errorMessage, schemaContext);

  // Extract the WHERE clause if AI returned the entire SELECT statement
  const whereMatch = fixed.match(/\bwhere\s+([\s\S]+?)(?:\s+order\s+by|\s+limit|;|$)/i);
  if (whereMatch && whereMatch[1]) {
    return sanitizeFilter(whereMatch[1]);
  }

  return sanitizeFilter(fixed);
}
