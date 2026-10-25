import { useCallback, useMemo } from "react";
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { TableInfo } from "../../shared/types";
import { MQL_METHODS, MQL_OPERATORS, SQL_KEYWORDS } from "./editorSupport";

export interface SchemaCache {
  tables: TableInfo[];
  tableColumns: Map<string, { name: string; type: string }[]>;
  timestamp: number;
}

interface CompletionItem {
  label: string;
  type: string;
  detail?: string;
}

/** Autocomplete sources for SQL (indexed by first char) and MQL, derived from the schema cache. */
export function useSchemaCompletions(schemaCache: SchemaCache) {
  const allSqlCompletions = useMemo(() => {
    const list: CompletionItem[] = [];
    for (const kw of SQL_KEYWORDS) list.push({ label: kw, type: "keyword" });
    for (const table of schemaCache.tables) list.push({ label: table.name, type: "class", detail: "table" });
    for (const [tableName, columns] of schemaCache.tableColumns) {
      for (const col of columns) {
        list.push({ label: `${tableName}.${col.name}`, type: "property", detail: col.type });
        list.push({ label: col.name, type: "property", detail: `${tableName}.${col.type}` });
      }
    }
    return list;
  }, [schemaCache]);

  const completionsIndex = useMemo(() => {
    const byChar = new Map<string, CompletionItem[]>();
    for (const item of allSqlCompletions) {
      const ch = item.label[0]?.toLowerCase() ?? "";
      let bucket = byChar.get(ch);
      if (!bucket) {
        bucket = [];
        byChar.set(ch, bucket);
      }
      bucket.push(item);
    }
    return { all: allSqlCompletions, byChar };
  }, [allSqlCompletions]);

  const sqlCompletionSource = useCallback((context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[\w.]*/);
    if (!word || (word.from === word.to && !context.explicit)) return null;

    const query = word.text.toLowerCase();
    const firstChar = query[0];
    const candidates = firstChar ? completionsIndex.byChar.get(firstChar) ?? [] : completionsIndex.all;
    const matches = query ? candidates.filter((item) => item.label.toLowerCase().startsWith(query)) : candidates;

    return { from: word.from, options: matches, validFor: /^[\w.]*$/ };
  }, [completionsIndex]);

  const mongoCollections = useMemo(
    () => schemaCache.tables.map((t) => ({ label: t.name, type: "class", detail: "collection" })),
    [schemaCache.tables],
  );

  // MQL completion: collections after "db.", methods after ".", $ operators.
  const mongoCompletionSource = useCallback((context: CompletionContext): CompletionResult | null => {
    const dbMatch = context.matchBefore(/db\.\w*/);
    if (dbMatch) {
      return { from: dbMatch.from + 3, options: mongoCollections, validFor: /^\w*$/ };
    }
    const opMatch = context.matchBefore(/\$\w*/);
    if (opMatch) {
      return {
        from: opMatch.from,
        options: MQL_OPERATORS.map((o) => ({ label: o, type: "keyword" })),
        validFor: /^\$\w*$/,
      };
    }
    const methodMatch = context.matchBefore(/\.\w*/);
    if (methodMatch) {
      return {
        from: methodMatch.from + 1,
        options: MQL_METHODS.map((m) => ({ label: m, type: "function", detail: "method" })),
        validFor: /^\w*$/,
      };
    }
    return null;
  }, [mongoCollections]);

  return { sqlCompletionSource, mongoCompletionSource };
}
