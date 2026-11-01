import { invoke } from "@tauri-apps/api/core";

export const generateSql = (prompt: string, schemaContext: string) =>
  invoke<string>("generate_sql", { prompt, schemaContext });

export const generateFilters = (prompt: string, columnsJson: string, isMongo: boolean) =>
  invoke<string>("generate_filters", { prompt, columnsJson, isMongo });

export const fixSqlError = (sql: string, error: string, schemaContext: string) =>
  invoke<string>("fix_sql_error", { sql, error, schemaContext });

export const explainSql = (sql: string, schemaContext: string) =>
  invoke<string>("explain_sql", { sql, schemaContext });

export const saveToFile = (path: string, content: string) =>
  invoke<void>("save_to_file", { path, content });

