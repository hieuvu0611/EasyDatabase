import { invoke } from "@tauri-apps/api/core";
import type { TableInfo, ColumnInfo, ForeignKeyInfo, SchemaInfo, IndexInfo, CatalogEntry, QueryResult } from "../../shared/types";

export const listDatabases = (connId: string) =>
  invoke<string[]>("list_databases", { connId });

export const switchMongoDb = (connId: string, dbName: string) =>
  invoke<void>("switch_mongo_db", { connId, dbName });

export const runQuery = (connId: string, sql: string) =>
  invoke<QueryResult>("run_query", { connId, sql });

/** Backend-enforced read-only execution: rejects anything that is not a read, regardless of the connection's read-only flag. */
export const runReadOnlyQuery = (connId: string, sql: string) =>
  invoke<QueryResult>("run_read_only_query", { connId, sql });

/** Row change request: the agent supplies new values only; the backend reads the current ones. */
export interface RowChangeRequest {
  table: string;
  pk_column: string;
  changes: Array<{ pk_value: unknown; values: Record<string, unknown> }>;
}

export interface RowDiff {
  pk_value: unknown;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface ChangeSetPreview {
  token: string;
  table: string;
  pk_column: string;
  rows: RowDiff[];
  unchanged_pks: unknown[];
  missing_pks: unknown[];
}

export interface ChangeSetApplyResult {
  rows_applied: number;
  verified: boolean;
  mismatches: unknown[];
}

export const previewRowChanges = (connId: string, input: RowChangeRequest) =>
  invoke<ChangeSetPreview>("preview_row_changes", { connId, input });

/** Execution plan of one read statement; the backend refuses anything that could write. */
export const explainQuery = (connId: string, sql: string, analyze: boolean) =>
  invoke<QueryResult>("explain_query", { connId, sql, analyze });

export const applyRowChanges = (connId: string, token: string) =>
  invoke<ChangeSetApplyResult>("apply_row_changes", { connId, token });

export const saveSettings = <T>(settings: T) =>
  invoke<T>("save_settings", { settings });

export const listSchemas = (connId: string) =>
  invoke<SchemaInfo[]>("list_schemas", { connId });

export const listTables = (connId: string) =>
  invoke<TableInfo[]>("list_tables", { connId });

export const listCatalog = (connId: string) =>
  invoke<CatalogEntry[]>("list_catalog", { connId });

export const describeTable = (connId: string, table: string) =>
  invoke<ColumnInfo[]>("describe_table", { connId, table });

export interface TableSchemaInfo {
  table_name: string;
  columns: ColumnInfo[];
}

export const describeSchema = (connId: string) =>
  invoke<TableSchemaInfo[]>("describe_schema", { connId });

export const listIndexes = (connId: string, table: string) =>
  invoke<IndexInfo[]>("list_indexes", { connId, table });

export const listForeignKeys = (connId: string, table: string) =>
  invoke<ForeignKeyInfo[]>("list_foreign_keys", { connId, table });

export const listAllForeignKeys = (connId: string) =>
  invoke<Record<string, ForeignKeyInfo[]>>("list_all_foreign_keys", { connId });

export interface DependencyInfo {
  object_name: string;
  object_type: string;
  old_definition: string;
  new_definition: string;
}

export interface RefactorPreview {
  dependencies: DependencyInfo[];
  generated_ddl: string;
}

export const getRefactorPreview = (
  connId: string,
  table: string,
  column: string | null,
  newName: string
) => invoke<RefactorPreview>("get_refactor_preview", { connId, table, column, newName });

export const executeRefactor = (connId: string, ddl: string) =>
  invoke<any>("execute_refactor", { connId, ddl });

