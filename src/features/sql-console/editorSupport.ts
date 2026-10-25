import { StreamLanguage } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { Diagnostic } from "@codemirror/lint";
import type { QueryTab } from "./QueryTabsBar";

// MQL (MongoDB Query Language) syntax highlighting
export const mqlLanguage = StreamLanguage.define({
  token(stream) {
    // Skip whitespace
    if (stream.eatSpace()) return null;

    // Strings (single and double quotes)
    if (stream.match(/^["'][^"']*["']/)) return "string";
    if (stream.match(/^""/)) return "string";

    // Numbers
    if (stream.match(/^-?\d+\.?\d*/)) return "number";

    // Boolean and null
    if (stream.match(/^true\b/)) return "keyword";
    if (stream.match(/^false\b/)) return "keyword";
    if (stream.match(/^null\b/)) return "keyword";

    // Operators
    if (stream.match(/^[{}[\]():,]/)) return "bracket";
    if (stream.match(/^[<>]=?|==|!=|\+|\-|\*|\/|\$]/)) return "operator";

    // MongoDB operators (starting with $)
    if (stream.match(/^\$\w+/)) return "keyword";

    // Identifiers (field names, collection names)
    if (stream.match(/^[a-zA-Z_]\w*/)) {
      return "variable";
    }

    // Move past any other character
    stream.next();
    return null;
  },
});

// SQL Keywords for auto-completion
export const SQL_KEYWORDS = [
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "LIKE", "BETWEEN",
  "IS", "NULL", "TRUE", "FALSE", "ORDER", "BY", "ASC", "DESC", "LIMIT",
  "OFFSET", "GROUP", "HAVING", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER",
  "FULL", "CROSS", "ON", "AS", "DISTINCT", "COUNT", "SUM", "AVG", "MIN", "MAX",
  "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "DROP",
  "ALTER", "TABLE", "INDEX", "VIEW", "IF", "EXISTS", "PRIMARY", "KEY",
  "FOREIGN", "REFERENCES", "UNIQUE", "DEFAULT", "CONSTRAINT", "CASCADE",
  "UNION", "ALL", "INTERSECT", "EXCEPT", "CASE", "WHEN", "THEN", "ELSE",
  "END", "COALESCE", "NULLIF", "CAST", "CONVERT", "WITH", "RECURSIVE",
  "RETURNING", "DISTINCT", "OVER", "PARTITION", "ROW_NUMBER", "RANK",
  "DENSE_RANK", "LAG", "LEAD", "FIRST_VALUE", "LAST_VALUE", "NTH_VALUE",
];


export const MQL_METHODS = ["find", "findOne", "countDocuments", "sort", "limit", "skip"];
export const MQL_OPERATORS = [
  "$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in", "$nin",
  "$and", "$or", "$not", "$regex", "$exists", "$type", "$size", "$elemMatch",
];

export const MAX_LINT_DOC_LENGTH = 50_000;
export const MAX_LINT_DIAGNOSTICS = 50;
export const MAX_PERSIST_QUERY_LENGTH = 250_000;
export const MAX_FORMAT_QUERY_LENGTH = 100_000;

export const sqlLinter = (view: EditorView): Diagnostic[] => {
  const doc = view.state.doc;
  if (doc.length === 0 || doc.length > MAX_LINT_DOC_LENGTH) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];
  const docText = doc.toString();

  // 1. SELECT * Check
  const selectAllRegex = /\bSELECT\s+\*/gi;
  let match;
  while ((match = selectAllRegex.exec(docText)) !== null) {
    diagnostics.push({
      from: match.index,
      to: match.index + match[0].length,
      severity: "warning",
      message: "SELECT * might perform poorly on large tables. Consider listing columns explicitly.",
    });
    if (diagnostics.length >= MAX_LINT_DIAGNOSTICS) return diagnostics;
  }

  // 2. Comma Join Check (Implicit Cross Join)
  const commaJoinRegex = /\bFROM\s+[a-zA-Z_]\w*\s*,\s*[a-zA-Z_]\w*\b/gi;
  while ((match = commaJoinRegex.exec(docText)) !== null) {
    diagnostics.push({
      from: match.index,
      to: match.index + match[0].length,
      severity: "warning",
      message: "Comma-separated implicit joins can cause performance issues (Cartesian product). Use explicit JOIN ... ON syntax.",
    });
    if (diagnostics.length >= MAX_LINT_DIAGNOSTICS) return diagnostics;
  }

  // 3. Non-Sargable WHERE Function Call Check (e.g., WHERE DATE(col) = )
  const nonSargableRegex = /\bWHERE\s+[a-zA-Z_]\w*\(\s*[a-zA-Z_]\w*\s*\)/gi;
  while ((match = nonSargableRegex.exec(docText)) !== null) {
    diagnostics.push({
      from: match.index,
      to: match.index + match[0].length,
      severity: "warning",
      message: "Applying functions to columns inside WHERE clause may disable index usage (Non-Sargable Query).",
    });
    if (diagnostics.length >= MAX_LINT_DIAGNOSTICS) return diagnostics;
  }

  return diagnostics;
};

export const CM_BASIC_SETUP = Object.freeze({
  lineNumbers: true,
  foldGutter: false,
  closeBrackets: true,
  bracketMatching: false,
  history: true,
  highlightActiveLine: true,
  highlightSelectionMatches: false,
  autocompletion: false,
});

export interface DocStatement {
  text: string;
  from: number;
  to: number;
}

export function extractStatementsFromDoc(doc: string, stopAfterCursor?: number): DocStatement[] {
  const statements: DocStatement[] = [];
  const len = doc.length;
  let i = 0;
  let start = 0;

  while (i < len) {
    // Line comment: --
    if (doc[i] === "-" && i + 1 < len && doc[i + 1] === "-") {
      i += 2;
      while (i < len && doc[i] !== "\n") i++;
      continue;
    }

    // Block comment: /*
    if (doc[i] === "/" && i + 1 < len && doc[i + 1] === "*") {
      i += 2;
      while (i + 1 < len && !(doc[i] === "*" && doc[i + 1] === "/")) i++;
      if (i + 1 < len) i += 2;
      else i = len;
      continue;
    }

    // Single-quote string: '
    if (doc[i] === "'") {
      i++;
      while (i < len) {
        if (doc[i] === "'") {
          if (i + 1 < len && doc[i + 1] === "'") {
            i += 2;
          } else {
            i++;
            break;
          }
        } else if (doc[i] === "\\" && i + 1 < len) {
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }

    // Double-quote identifier: "
    if (doc[i] === '"') {
      i++;
      while (i < len) {
        if (doc[i] === '"') {
          if (i + 1 < len && doc[i + 1] === '"') {
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      continue;
    }

    // Backtick identifier: `
    if (doc[i] === "`") {
      i++;
      while (i < len) {
        if (doc[i] === "`") {
          if (i + 1 < len && doc[i + 1] === "`") {
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      continue;
    }

    // Dollar-quoted strings ($$ or $tag$)
    if (doc[i] === "$") {
      let tagEnd = i + 1;
      while (tagEnd < len && /[a-zA-Z0-9_]/.test(doc[tagEnd])) {
        tagEnd++;
      }
      if (tagEnd < len && doc[tagEnd] === "$") {
        const tag = doc.slice(i, tagEnd + 1);
        i = tagEnd + 1;
        const closeIdx = doc.indexOf(tag, i);
        if (closeIdx !== -1) {
          i = closeIdx + tag.length;
        } else {
          i = len;
        }
        continue;
      }
    }

    // Semicolon delimiter
    if (doc[i] === ";") {
      const rawSlice = doc.slice(start, i);
      const text = rawSlice.trim();
      if (text) {
        const leadingWs = rawSlice.length - rawSlice.trimStart().length;
        statements.push({ text, from: start + leadingWs, to: i });
        if (stopAfterCursor !== undefined && i >= stopAfterCursor) {
          return statements;
        }
      }
      i++;
      start = i;
      continue;
    }

    i++;
  }

  if (start < len) {
    const rawSlice = doc.slice(start);
    const text = rawSlice.trim();
    if (text) {
      const leadingWs = rawSlice.length - rawSlice.trimStart().length;
      statements.push({ text, from: start + leadingWs, to: len });
    }
  }

  return statements;
}

export function persistTabsToStorage(scope: string, tabsToSave: QueryTab[]) {
  if (!scope || tabsToSave.length === 0) return;
  try {
    const safeTabs = tabsToSave.map((t) =>
      t.query.length > MAX_PERSIST_QUERY_LENGTH
        ? { ...t, query: t.query.slice(0, MAX_PERSIST_QUERY_LENGTH) }
        : t
    );
    localStorage.setItem(`easydatabase_console_tabs_${scope}`, JSON.stringify(safeTabs));
  } catch {
    // Ignore storage quota errors so large pasted scripts never crash the UI
  }
}

/** Picks the SQL to run: whole doc, current selection, or the statement under the cursor. */
export function pickQueryToRun(view: EditorView | null, fallbackText: string, runAll?: boolean): string {
  if (!view) return fallbackText.trim();
  if (runAll) return view.state.doc.toString().trim();

  const sel = view.state.selection.main;
  if (!sel.empty) return view.state.sliceDoc(sel.from, sel.to).trim();

  const doc = view.state.doc.toString();
  const cursor = sel.head;
  const statements = extractStatementsFromDoc(doc, cursor);
  if (statements.length === 0) return doc.trim();

  for (const stmt of statements) {
    if (cursor >= stmt.from && cursor <= stmt.to + 1) return stmt.text;
  }

  let closest = statements[0];
  let minDistance = Infinity;
  for (const stmt of statements) {
    const dist = Math.min(Math.abs(cursor - stmt.from), Math.abs(cursor - stmt.to));
    if (dist < minDistance) {
      minDistance = dist;
      closest = stmt;
    }
  }
  return closest.text || doc.trim();
}
