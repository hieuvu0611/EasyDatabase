import {
  deserializeDocPkKey,
  formatDocPkDisplay,
  serializeDocPkKey,
  unwrapExtendedJsonScalar,
} from "../../shared/bsonExtendedJson";

export { deserializeDocPkKey, formatDocPkDisplay, serializeDocPkKey };

export const FIELD_TYPES = [
  "string",
  "number",
  "boolean",
  "date",
  "objectid",
  "null",
  "object",
  "array",
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

const OBJECT_ID_LENGTH = 24;
const HEX_RADIX = 16;

function randomObjectId(): string {
  return Array.from({ length: OBJECT_ID_LENGTH }, () =>
    Math.floor(Math.random() * HEX_RADIX).toString(HEX_RADIX)
  ).join("");
}

/** Default value for a freshly added field of the given type. */
export function defaultForType(type: FieldType): unknown {
  switch (type) {
    case "number":
      return 0;
    case "boolean":
      return false;
    case "date":
      return { $date: new Date().toISOString() };
    case "objectid":
      return { $oid: randomObjectId() };
    case "null":
      return null;
    case "object":
      return {};
    case "array":
      return [];
    default:
      return "";
  }
}

/** Converts an existing value when the user changes a field's type. */
export function convertToType(current: unknown, type: FieldType): unknown {
  const extScalar = unwrapExtendedJsonScalar(current);
  const rawStr = extScalar ? extScalar.displayValue : String(current ?? "");
  switch (type) {
    case "string":
      if (current === null || current === undefined) return "";
      if (extScalar) return extScalar.displayValue;
      return typeof current === "object" ? JSON.stringify(current) : String(current);
    case "number": {
      const n = Number(rawStr);
      return Number.isNaN(n) ? 0 : n;
    }
    case "boolean":
      return Boolean(current) && rawStr !== "false" && rawStr !== "0";
    case "null":
      return null;
    case "array":
      return Array.isArray(current)
        ? current
        : current === null || current === undefined
        ? []
        : [current];
    case "object":
      return current && typeof current === "object" && !Array.isArray(current) && !extScalar
        ? current
        : { value: current };
    case "date": {
      const d = new Date(rawStr);
      return Number.isNaN(d.getTime())
        ? defaultForType("date")
        : { $date: d.toISOString() };
    }
    case "objectid":
      return /^[0-9a-f]{24}$/i.test(rawStr)
        ? { $oid: rawStr }
        : defaultForType("objectid");
  }
}

/** True when `value` currently is of the (display) type `type`. */
export function isCurrentType(value: unknown, type: FieldType, bson: string | null): boolean {
  if (value === null || value === undefined) return type === "null";
  if (bson) {
    const b = bson.toLowerCase();
    if (type === "number") {
      return b === "int32" || b === "int64" || b === "double" || b === "decimal128";
    }
    if (type === "boolean") return b === "bool";
    return b === type;
  }
  if (Array.isArray(value)) return type === "array";
  return typeof value === type;
}
