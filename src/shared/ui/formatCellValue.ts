export interface FormattedCellValue {
  raw: string;
  isJson: boolean;
}

/** Render a cell value for display: NULL, pretty JSON for objects/JSON strings, else String(). */
export function formatCellValue(value: unknown): FormattedCellValue {
  if (value === null || value === undefined) return { raw: "NULL", isJson: false };
  if (typeof value === "object") return { raw: JSON.stringify(value, null, 2), isJson: true };

  const str = String(value);
  const looksLikeJson =
    (str.startsWith("{") && str.endsWith("}")) || (str.startsWith("[") && str.endsWith("]"));
  if (!looksLikeJson) return { raw: str, isJson: false };
  try {
    return { raw: JSON.stringify(JSON.parse(str), null, 2), isJson: true };
  } catch {
    return { raw: str, isJson: false };
  }
}

export interface JsonCellValue {
  tree: object;
  /** True when the cell held a JSON string (e.g. a text column) rather than an object. */
  fromString: boolean;
}

/** Extract an object/array from a cell for tree display; null when the cell is not JSON. */
export function toJsonCellValue(value: unknown): JsonCellValue | null {
  if (typeof value === "object" && value !== null) return { tree: value, fromString: false };
  if (typeof value !== "string") return null;
  const str = value.trim();
  const looksLikeJson =
    (str.startsWith("{") && str.endsWith("}")) || (str.startsWith("[") && str.endsWith("]"));
  if (!looksLikeJson) return null;
  try {
    return { tree: JSON.parse(str) as object, fromString: true };
  } catch {
    return null;
  }
}
