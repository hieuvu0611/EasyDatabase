/** Mirrors `export::ExportFormat` (src-tauri/src/export/mod.rs). */
export type ExportFormat = "csv" | "json" | "jsonl" | "sql";

export type CsvDelimiter = "," | ";" | "\t" | "|";

/** Mirrors `export::ExportOptions`. CSV-only fields are ignored for JSON formats. */
export interface ExportOptions {
  format: ExportFormat;
  delimiter: CsvDelimiter;
  includeHeader: boolean;
  utf8Bom: boolean;
}

/** Mirrors `commands::export::StartExportInput`. */
export interface StartExportInput {
  /** UUID minted by the caller so the job is tracked before the first event arrives. */
  jobId: string;
  connId: string;
  /** Schema (Postgres) or database (MySQL/MongoDB); omit for the connection's current one. */
  namespace?: string;
  tables: string[];
  /** A file for one table, a folder for several. */
  outputPath: string;
  options: ExportOptions;
}

export const FORMAT_EXTENSION: Record<ExportFormat, string> = {
  csv: "csv",
  json: "json",
  jsonl: "jsonl",
  sql: "sql",
};

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  format: "csv",
  delimiter: ",",
  includeHeader: true,
  utf8Bom: false,
};
