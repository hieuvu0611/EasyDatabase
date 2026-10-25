import { FORMAT_EXTENSION, type ExportFormat } from "./types";

/** Suggested file name when exporting a single table. */
export function defaultFileName(table: string, format: ExportFormat): string {
  return `${table}.${FORMAT_EXTENSION[format]}`;
}

/** Keep a chosen file path in sync with the format (e.g. `a.csv` → `a.json`). */
export function swapExtension(path: string, from: ExportFormat, to: ExportFormat): string {
  const oldExt = `.${FORMAT_EXTENSION[from]}`;
  if (!path.toLowerCase().endsWith(oldExt)) return path;
  return `${path.slice(0, -oldExt.length)}.${FORMAT_EXTENSION[to]}`;
}
