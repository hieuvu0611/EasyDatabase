import { invoke } from "@tauri-apps/api/core";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, QueryResult, BatchEditInput } from "../../shared/types";
import { cellAt } from "../../shared/resultSet";
import type { OpenObject } from "../../stores/workspaceStore";
import { qualifyTable } from "./filter/filterUtils";

/**
 * Retained as a no-op compatibility helper; all object-view operations now pass
 * their explicit `namespace` directly per operation instead of mutating shared driver state.
 */
export const ensureMongoDb = async (_object: Pick<OpenObject, "connId" | "engine" | "database">) => {};

export const describeTable = (connId: string, table: string, namespace?: string) =>
  invoke<ColumnInfo[]>("describe_table", { connId, table, ...(namespace ? { namespace } : {}) });

export const listIndexes = (connId: string, table: string, namespace?: string) =>
  invoke<IndexInfo[]>("list_indexes", { connId, table, ...(namespace ? { namespace } : {}) });

export const listForeignKeys = (connId: string, table: string, namespace?: string) =>
  invoke<ForeignKeyInfo[]>("list_foreign_keys", { connId, table, ...(namespace ? { namespace } : {}) });

export const runQuery = (connId: string, sql: string, namespace?: string) =>
  invoke<QueryResult>("run_query", { connId, sql, ...(namespace ? { namespace } : {}) });

export const countRows = (connId: string, table: string, namespace?: string) =>
  invoke<number>("count_rows", { connId, table, ...(namespace ? { namespace } : {}) });

export const applyBatchEdits = (connId: string, input: BatchEditInput) =>
  invoke<QueryResult>("apply_batch_edits", { connId, input });

/**
 * Fetch reference table data for a foreign key.
 * Returns the primary key and first display column for dropdown options.
 */
export const fetchForeignKeyReference = async (
  connId: string,
  table: string,
  engine?: string,
  namespace?: string
): Promise<{ value: string; label: string }[]> => {
  const quoteIdent = (ident: string) =>
    engine === "mysql"
      ? `\`${ident.replace(/`/g, "``")}\``
      : `"${ident.replace(/"/g, '""')}"`;

  // First get the table structure to find the primary key
  const columns = await describeTable(connId, table, namespace);
  const pkColumn = columns.find((c) => c.is_pk)?.name;
  const qualified = qualifyTable(table, engine, namespace);

  if (!pkColumn) {
    // Fallback: just get first column
    const data = await runQuery(connId, `SELECT * FROM ${qualified} LIMIT 100`, namespace);
    return data.rows.map((row) => ({
      value: String(cellAt(row, 0) ?? "").replace(/'/g, "''"),
      label: String(cellAt(row, 0) ?? ""),
    }));
  }

  // Get the PK and try to find a display column (name, title, email, etc.)
  const displayColumn = columns.find(
    (c) => c.is_pk === false && /^(name|title|email|description|label|code)$/i.test(c.name)
  )?.name;

  const selectColumns = displayColumn
    ? `${quoteIdent(pkColumn)}, ${quoteIdent(displayColumn)}`
    : quoteIdent(pkColumn);

  const data = await runQuery(connId, `SELECT ${selectColumns} FROM ${qualified} LIMIT 100`, namespace);

  return data.rows.map((row) => ({
    value: String(cellAt(row, 0) ?? "").replace(/'/g, "''"),
    label: displayColumn ? String(cellAt(row, 1) ?? "") : String(cellAt(row, 0) ?? ""),
  }));
};

export const getCsvHeaders = (filePath: string) =>
  invoke<string[]>("get_csv_headers", { filePath });

export const getJsonKeys = (filePath: string) =>
  invoke<string[]>("get_json_keys", { filePath });

export const getCsvHeadersFromString = (content: string) =>
  invoke<string[]>("get_csv_headers_from_string", { content });

export const getJsonKeysFromString = (content: string) =>
  invoke<string[]>("get_json_keys_from_string", { content });

export interface CsvImportOptions {
  inferColumns: string[];
  nullMode: "preserve" | "empty" | "literal_null";
}

export const importCsvData = (
  connId: string,
  table: string,
  filePath: string,
  mapping: Record<string, string>,
  namespace?: string,
  options?: CsvImportOptions
) => invoke<void>("import_csv_data", { connId, table, filePath, mapping, options, ...(namespace ? { namespace } : {}) });

export const importJsonData = (
  connId: string,
  table: string,
  filePath: string,
  mapping: Record<string, string>,
  namespace?: string
) => invoke<void>("import_json_data", { connId, table, filePath, mapping, ...(namespace ? { namespace } : {}) });

export const importRawCsvData = (
  connId: string,
  table: string,
  content: string,
  mapping: Record<string, string>,
  namespace?: string,
  options?: CsvImportOptions
) => invoke<void>("import_raw_csv_data", { connId, table, content, mapping, options, ...(namespace ? { namespace } : {}) });

export const importRawJsonData = (
  connId: string,
  table: string,
  content: string,
  mapping: Record<string, string>,
  namespace?: string
) => invoke<void>("import_raw_json_data", { connId, table, content, mapping, ...(namespace ? { namespace } : {}) });

export const generateMockData = (
  connId: string,
  table: string,
  options: Record<string, unknown>,
  namespace?: string
) => invoke<void>("generate_mock_data", { connId, table, options, ...(namespace ? { namespace } : {}) });

export const createDatabaseBackup = (connId: string, outputPath: string, namespace?: string) =>
  invoke<void>("create_database_backup", { connId, outputPath, ...(namespace ? { namespace } : {}) });

export const restoreDatabaseBackup = (connId: string, filePath: string, namespace?: string) =>
  invoke<void>("restore_database_backup", { connId, filePath, ...(namespace ? { namespace } : {}) });
