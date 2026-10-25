import { invoke } from "@tauri-apps/api/core";
import {
  DataSyncOptions,
  QueryResult,
  SchemaDiffResult,
  SchemaSyncOptions,
  TableDataDiff,
} from "../../shared/types";

export async function compareDbSchemas(
  sourceId: string,
  targetId: string
): Promise<SchemaDiffResult> {
  return invoke<SchemaDiffResult>("compare_db_schemas", { sourceId, targetId });
}

export async function generateSchemaSyncScript(
  diff: SchemaDiffResult,
  options?: SchemaSyncOptions
): Promise<string> {
  return invoke<string>("generate_schema_sync_script", { diff, options });
}

export async function compareDbTableData(
  sourceId: string,
  targetId: string,
  tableName: string,
  pkCols: string[]
): Promise<TableDataDiff> {
  const pkCol = pkCols[0] ?? "";
  return invoke<TableDataDiff>("compare_db_table_data", {
    sourceId,
    targetId,
    tableName,
    pkCol,
    pkCols,
  });
}

export async function generateDataSyncScript(
  diff: TableDataDiff,
  targetEngine: string,
  options?: DataSyncOptions
): Promise<string> {
  return invoke<string>("generate_data_sync_script", {
    diff,
    targetEngine,
    options,
  });
}

export async function executeSyncSql(
  targetId: string,
  sql: string
): Promise<QueryResult> {
  return invoke<QueryResult>("execute_sync_sql", { targetId, sql });
}
