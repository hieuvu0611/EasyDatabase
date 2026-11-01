import { invoke } from "@tauri-apps/api/core";
import type { TableInfo, TableListing, ColumnInfo, ForeignKeyInfo, SchemaInfo, IndexInfo, CatalogEntry, QueryResult } from "../../shared/types";

export const listDatabases = (connId: string) =>
  invoke<string[]>("list_databases", { connId });

export const switchMongoDb = (connId: string, dbName: string) =>
  invoke<void>("switch_mongo_db", { connId, dbName });

export const runQuery = (connId: string, sql: string, namespace?: string) =>
  invoke<QueryResult>("run_query", { connId, sql, ...(namespace ? { namespace } : {}) });

/** Backend-enforced read-only execution: rejects anything that is not a read, regardless of the connection's read-only flag. */
export const runReadOnlyQuery = (connId: string, sql: string, namespace?: string) =>
  invoke<QueryResult>("run_read_only_query", { connId, sql, ...(namespace ? { namespace } : {}) });

/** Row change request: the agent supplies new values only; the backend reads the current ones. */
export interface RowChangeRequest {
  table: string;
  namespace?: string;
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
export const explainQuery = (connId: string, sql: string, analyze: boolean, namespace?: string) =>
  invoke<QueryResult>("explain_query", { connId, sql, analyze, ...(namespace ? { namespace } : {}) });

export const applyRowChanges = (connId: string, token: string) =>
  invoke<ChangeSetApplyResult>("apply_row_changes", { connId, token });

export const saveSettings = <T>(settings: T) =>
  invoke<T>("save_settings", { settings });

export const listSchemas = (connId: string, namespace?: string) =>
  invoke<SchemaInfo[]>("list_schemas", { connId, ...(namespace ? { namespace } : {}) });

export const listTables = (connId: string, namespace?: string) =>
  invoke<TableInfo[]>("list_tables", { connId, ...(namespace ? { namespace } : {}) });

/** Explorer listing: same tables as `listTables`, plus whether the engine capped the list. */
export const listTableListing = (connId: string, namespace?: string) =>
  invoke<TableListing>("list_table_listing", { connId, ...(namespace ? { namespace } : {}) });

export const listCatalog = (connId: string) =>
  invoke<CatalogEntry[]>("list_catalog", { connId });

export const describeTable = (connId: string, table: string, namespace?: string) =>
  invoke<ColumnInfo[]>("describe_table", { connId, table, ...(namespace ? { namespace } : {}) });

export interface TableSchemaInfo {
  table_name: string;
  columns: ColumnInfo[];
}

export const describeSchema = (connId: string, namespace?: string) =>
  invoke<TableSchemaInfo[]>("describe_schema", { connId, ...(namespace ? { namespace } : {}) });

export const listIndexes = (connId: string, table: string, namespace?: string) =>
  invoke<IndexInfo[]>("list_indexes", { connId, table, ...(namespace ? { namespace } : {}) });

export const listForeignKeys = (connId: string, table: string, namespace?: string) =>
  invoke<ForeignKeyInfo[]>("list_foreign_keys", { connId, table, ...(namespace ? { namespace } : {}) });

export const listAllForeignKeys = (connId: string, namespace?: string) =>
  invoke<Record<string, ForeignKeyInfo[]>>("list_all_foreign_keys", {
    connId,
    ...(namespace ? { namespace } : {}),
  });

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
  newName: string,
  namespace?: string
) =>
  invoke<RefactorPreview>("get_refactor_preview", {
    connId,
    table,
    column,
    newName,
    ...(namespace ? { namespace } : {}),
  });

export const executeRefactor = (connId: string, ddl: string, table: string, column: string | null, newName: string, namespace?: string) =>
  invoke<void>("execute_refactor", { connId, ddl, table, column, newName, ...(namespace ? { namespace } : {}) });

export const clearTable = (connId: string, table: string, namespace?: string) =>
  invoke<void>("clear_table", { connId, table, ...(namespace ? { namespace } : {}) });

export const dropTable = (connId: string, table: string, namespace?: string) =>
  invoke<void>("drop_table", { connId, table, ...(namespace ? { namespace } : {}) });

