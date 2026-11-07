import { parseMongoShell } from "./mongoShellParser";

/** Parse MongoDB shell-style literals into Extended JSON without running JavaScript. */
export const parseMongoQuery = (queryStr: string): unknown => {
  if (!queryStr || !queryStr.trim()) return {};
  try {
    return parseMongoShell(queryStr);
  } catch (error) {
    throw new Error(`Failed to parse MongoDB query: ${error}`);
  }
};

/** Convert MongoDB Extended JSON into user-friendly MongoDB shell syntax. */
export const ejsonToMongoShell = (val: any): string => {
  if (val === null) return "null";
  if (val === undefined) return "undefined";
  if (typeof val === "string") return JSON.stringify(val);
  if (typeof val === "number" || typeof val === "boolean") return String(val);

  if (Array.isArray(val)) {
    return "[" + val.map(ejsonToMongoShell).join(", ") + "]";
  }

  if (typeof val === "object") {
    const keys = Object.keys(val);
    if (keys.length === 1) {
      const k = keys[0];
      if (k === "$oid") return `ObjectId(${JSON.stringify(val[k])})`;
      if (k === "$date") return `ISODate(${JSON.stringify(val[k])})`;
      if (k === "$numberLong") return `NumberLong(${JSON.stringify(val[k])})`;
      if (k === "$numberDecimal") return `NumberDecimal(${JSON.stringify(val[k])})`;
      if (k === "$numberDouble") return `Double(${JSON.stringify(val[k])})`;
      if (k === "$numberInt") return `NumberInt(${JSON.stringify(val[k])})`;
      if (k === "$uuid") return `UUID(${JSON.stringify(val[k])})`;
      if (k === "$minKey") return "MinKey()";
      if (k === "$maxKey") return "MaxKey()";
    }
    if (keys.length === 2 && val.$regex !== undefined && val.$options !== undefined) {
      return `/${val.$regex}/${val.$options}`;
    }

    const parts = [];
    for (const key of keys) {
      const escapedKey = /^[a-zA-Z_]\w*$/.test(key) ? key : JSON.stringify(key);
      parts.push(`${escapedKey}: ${ejsonToMongoShell(val[key])}`);
    }
    return "{ " + parts.join(", ") + " }";
  }

  return String(val);
};
