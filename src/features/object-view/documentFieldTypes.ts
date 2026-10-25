export const FIELD_TYPES = ["string", "number", "boolean", "date", "objectid", "null", "object", "array"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

const OBJECT_ID_LENGTH = 24;
const HEX_RADIX = 16;

function randomObjectId(): string {
  return Array.from({ length: OBJECT_ID_LENGTH }, () => Math.floor(Math.random() * HEX_RADIX).toString(HEX_RADIX)).join("");
}

/** Default value for a freshly added field of the given type. */
export function defaultForType(type: FieldType): unknown {
  switch (type) {
    case "number": return 0;
    case "boolean": return false;
    case "date": return new Date().toISOString();
    case "objectid": return randomObjectId();
    case "null": return null;
    case "object": return {};
    case "array": return [];
    default: return "";
  }
}

/** Converts an existing value when the user changes a field's type. */
export function convertToType(current: unknown, type: FieldType): unknown {
  switch (type) {
    case "string": return typeof current === "object" ? JSON.stringify(current) : String(current);
    case "number": { const n = Number(current); return Number.isNaN(n) ? 0 : n; }
    case "boolean": return Boolean(current);
    default: return defaultForType(type);
  }
}

/** True when `value` currently is of the (display) type `type`. */
export function isCurrentType(value: unknown, type: FieldType, bson: string | null): boolean {
  if (value === null) return type === "null";
  if (bson) return bson.toLowerCase() === type || (bson === "Date" && type === "date");
  if (Array.isArray(value)) return type === "array";
  return typeof value === type;
}
