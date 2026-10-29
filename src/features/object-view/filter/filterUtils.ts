/**
 * Utilities for SQL / PostgreSQL quick filter handling in DataGrid.
 */

export interface SuggestionItem {
  label: string;
  insertText: string;
  type: "column" | "operator";
  detail?: string;
}

/**
 * Quotes an identifier correctly based on the database engine.
 * PostgreSQL requires double quotes (preserves camelCase / special chars).
 * MySQL uses backticks.
 */
export function quoteIdent(ident: string, engine?: string): string {
  if (engine === "mysql") {
    return `\`${ident.replace(/`/g, "``")}\``;
  }
  return `"${ident.replace(/"/g, '""')}"`;
}

/**
 * Qualifies a table identifier with its schema/namespace when applicable (e.g. PostgreSQL).
 * Quotes each identifier component independently so schema names containing dots or quotes remain safe.
 */
export function qualifyTable(table: string, engine?: string, namespace?: string): string {
  const trimmedNs = namespace?.trim();
  if (engine === "postgres" && trimmedNs) {
    return `${quoteIdent(trimmedNs, "postgres")}.${quoteIdent(table, "postgres")}`;
  }
  return quoteIdent(table, engine);
}

/**
 * Checks whether a Postgres identifier needs double quotes.
 * (e.g., has uppercase letters, spaces, hyphens, or begins with non-letter).
 */
export function shouldQuotePostgres(ident: string): boolean {
  return !/^[a-z_][a-z0-9_]*$/.test(ident);
}

/**
 * Formats a column identifier for insertion.
 * Quotes if necessary for Postgres or if already contains special characters.
 */
export function formatColumnForSql(colName: string, engine?: string): string {
  if (engine === "mysql") {
    return `\`${colName.replace(/`/g, "``")}\``;
  }
  // For PostgreSQL / SQLite / default: quote if it contains uppercase or special characters
  if (shouldQuotePostgres(colName)) {
    return `"${colName.replace(/"/g, '""')}"`;
  }
  return colName;
}

/**
 * Normalizes curly / typographic quotes (common on macOS / WebKit) to standard straight SQL quotes.
 */
export function normalizeQuotes(str: string): string {
  if (!str) return str;
  return str
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"');
}

/**
 * Sanitizes user filter text:
 * - Normalizes typographic quotes to straight quotes
 * - Trims whitespace
 * - Strips accidental leading "WHERE " or "where "
 */
export function sanitizeFilter(raw: string): string {
  let trimmed = normalizeQuotes(raw).trim();
  if (/^where\s+/i.test(trimmed)) {
    trimmed = trimmed.replace(/^where\s+/i, "").trim();
  }
  return trimmed;
}

/**
 * Extracts and separates an ORDER BY clause if present in the filter string.
 * Example: "status = 'active' ORDER BY created_at DESC"
 * -> { filter: "status = 'active'", orderBy: "created_at DESC" }
 */
export function extractFilterAndSort(raw: string): { filter: string; orderBy: string | null } {
  const normalized = normalizeQuotes(raw).trim();
  const match = normalized.match(/(\s+order\s+by\s+)([\s\S]+)$/i);
  if (!match || match.index === undefined) {
    return { filter: sanitizeFilter(normalized), orderBy: null };
  }

  const filterPart = sanitizeFilter(normalized.slice(0, match.index));
  const orderPart = match[2].trim();
  return {
    filter: filterPart,
    orderBy: orderPart || null,
  };
}

/**
 * Formats a cell value safely for SQL comparison.
 */
export function formatCellFilterValue(val: unknown): string {
  if (val === null || val === undefined) {
    return "NULL";
  }
  if (typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

/**
 * Builds a WHERE expression from a cell value.
 *
 * @param col Column name
 * @param val Cell value
 * @param mode "replace" (overwrite), "and" (append with AND), "exclude" (append != or IS NOT NULL)
 * @param currentFilter Currently applied filter
 * @param engine Database engine ('postgres', 'mysql', etc.)
 */
export function buildCellFilter(
  col: string,
  val: unknown,
  mode: "replace" | "and" | "exclude",
  currentFilter: string,
  engine?: string
): string {
  const quotedCol = quoteIdent(col, engine);
  let condition: string;

  if (val === null || val === undefined) {
    condition = mode === "exclude" ? `${quotedCol} IS NOT NULL` : `${quotedCol} IS NULL`;
  } else {
    const formattedVal = formatCellFilterValue(val);
    condition = mode === "exclude" ? `${quotedCol} != ${formattedVal}` : `${quotedCol} = ${formattedVal}`;
  }

  const cleanCurrent = sanitizeFilter(currentFilter);
  if (mode === "replace" || !cleanCurrent) {
    return condition;
  }

  return `(${cleanCurrent}) AND ${condition}`;
}

const COMMON_SQL_OPERATORS: { label: string; insertText: string; detail: string }[] = [
  { label: "ILIKE '%...%'", insertText: "ILIKE '%$1%'", detail: "Case-insensitive pattern match (Postgres)" },
  { label: "LIKE '%...%'", insertText: "LIKE '%$1%'", detail: "Pattern match" },
  { label: "= (Equals)", insertText: "= ", detail: "Equal to" },
  { label: "!= (Not Equals)", insertText: "!= ", detail: "Not equal to" },
  { label: "IS NULL", insertText: "IS NULL", detail: "Is null" },
  { label: "IS NOT NULL", insertText: "IS NOT NULL", detail: "Is not null" },
  { label: "IN (...)", insertText: "IN ($1)", detail: "In list" },
  { label: "> (Greater)", insertText: "> ", detail: "Greater than" },
  { label: "< (Less)", insertText: "< ", detail: "Less than" },
  { label: ">= (Greater or Equal)", insertText: ">= ", detail: "Greater than or equal" },
  { label: "<= (Less or Equal)", insertText: "<= ", detail: "Less than or equal" },
  { label: "BETWEEN", insertText: "BETWEEN $1 AND $2", detail: "Range check" },
  { label: "AND", insertText: "AND ", detail: "Logical AND" },
  { label: "OR", insertText: "OR ", detail: "Logical OR" },
];

export const COMMON_ORDER_KEYWORDS: { label: string; insertText: string; detail: string }[] = [
  { label: "ASC", insertText: "ASC", detail: "Ascending order" },
  { label: "DESC", insertText: "DESC", detail: "Descending order" },
  { label: "NULLS FIRST", insertText: "NULLS FIRST", detail: "Place NULL values first" },
  { label: "NULLS LAST", insertText: "NULLS LAST", detail: "Place NULL values last" },
];

/**
 * Returns autocomplete suggestions for ORDER BY clauses.
 */
export function getOrderBySuggestions(
  text: string,
  cursorOffset: number,
  columns: { name: string; data_type?: string }[],
  engine?: string
): SuggestionItem[] {
  const prefix = text.slice(0, cursorOffset);
  const lastCommaIndex = prefix.lastIndexOf(",");
  const currentSegment = (lastCommaIndex >= 0 ? prefix.slice(lastCommaIndex + 1) : prefix).trimStart();

  const match = prefix.match(/([a-zA-Z0-9_"]+)$/);
  const token = match ? match[1].toLowerCase().replace(/^"/, "") : "";

  const tokensInSegment = currentSegment.trim().split(/\s+/).filter(Boolean);
  const isTypingDirection =
    tokensInSegment.length >= 2 || (tokensInSegment.length === 1 && /\s+$/.test(prefix));

  const results: SuggestionItem[] = [];

  // Suggest direction keywords if after a column or typing direction
  if (isTypingDirection) {
    for (const kw of COMMON_ORDER_KEYWORDS) {
      if (!token || kw.label.toLowerCase().startsWith(token)) {
        results.push({
          label: kw.label,
          insertText: kw.insertText,
          type: "operator",
          detail: kw.detail,
        });
      }
    }
  }

  // Suggest columns
  for (const col of columns) {
    if (!token || col.name.toLowerCase().includes(token)) {
      results.push({
        label: col.name,
        insertText: formatColumnForSql(col.name, engine),
        type: "column",
        detail: col.data_type || "column",
      });
    }
  }

  return results.slice(0, 15);
}

/**
 * Returns autocomplete suggestions based on the cursor position and token.
 */
export function getFilterSuggestions(
  text: string,
  cursorOffset: number,
  columns: { name: string; data_type?: string }[],
  engine?: string
): SuggestionItem[] {
  const prefix = text.slice(0, cursorOffset);

  // If typing inside an ORDER BY clause in the main filter box, switch to order suggestions
  const orderByMatch = prefix.match(/\border\s+by\s+(.*)$/i);
  if (orderByMatch) {
    const afterOrderBy = orderByMatch[1];
    return getOrderBySuggestions(afterOrderBy, afterOrderBy.length, columns, engine);
  }

  // Match word characters or quote/dot
  const match = prefix.match(/([a-zA-Z0-9_"]+)$/);
  const token = match ? match[1].toLowerCase().replace(/^"/, "") : "";

  const results: SuggestionItem[] = [];

  // Suggest matching columns
  for (const col of columns) {
    if (!token || col.name.toLowerCase().includes(token)) {
      results.push({
        label: col.name,
        insertText: formatColumnForSql(col.name, engine),
        type: "column",
        detail: col.data_type || "column",
      });
    }
  }

  // Suggest operators if token matches or user is typing an operator / after whitespace
  const isAfterWhitespace = /\s+$/.test(prefix);
  if (token || isAfterWhitespace) {
    for (const op of COMMON_SQL_OPERATORS) {
      if (!token || op.label.toLowerCase().includes(token) || op.insertText.toLowerCase().startsWith(token)) {
        results.push({
          label: op.label,
          insertText: op.insertText.replace(/\$\d+/g, ""),
          type: "operator",
          detail: op.detail,
        });
      }
    }
  }

  return results.slice(0, 15);
}
