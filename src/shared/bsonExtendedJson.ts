export interface ExtendedJsonScalarInfo {
  wrapperKey: string;
  bsonType: string;
  displayValue: string;
  editValue: string;
}

export function unwrapExtendedJsonScalar(value: unknown): ExtendedJsonScalarInfo | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);

  if (keys.length === 1) {
    if (typeof record.$oid === "string") {
      return {
        wrapperKey: "$oid",
        bsonType: "ObjectId",
        displayValue: record.$oid,
        editValue: record.$oid,
      };
    }
    if (record.$date !== undefined) {
      let displayValue = "";
      if (typeof record.$date === "string") {
        displayValue = record.$date;
      } else if (typeof record.$date === "number") {
        displayValue = new Date(record.$date).toISOString();
      } else if (
        typeof record.$date === "object" &&
        record.$date !== null &&
        "$numberLong" in record.$date
      ) {
        const rawLong = (record.$date as Record<string, unknown>).$numberLong;
        const ms = Number(rawLong);
        displayValue = Number.isFinite(ms) ? new Date(ms).toISOString() : String(rawLong ?? "");
      } else {
        return null;
      }
      return {
        wrapperKey: "$date",
        bsonType: "Date",
        displayValue,
        editValue: displayValue,
      };
    }
    if (typeof record.$numberDecimal === "string" || typeof record.$numberDecimal === "number") {
      const s = String(record.$numberDecimal);
      return {
        wrapperKey: "$numberDecimal",
        bsonType: "Decimal128",
        displayValue: s,
        editValue: s,
      };
    }
    if (typeof record.$numberLong === "string" || typeof record.$numberLong === "number") {
      const s = String(record.$numberLong);
      return {
        wrapperKey: "$numberLong",
        bsonType: "Int64",
        displayValue: s,
        editValue: s,
      };
    }
    if (typeof record.$numberInt === "string" || typeof record.$numberInt === "number") {
      const s = String(record.$numberInt);
      return {
        wrapperKey: "$numberInt",
        bsonType: "Int32",
        displayValue: s,
        editValue: s,
      };
    }
    if (typeof record.$numberDouble === "string" || typeof record.$numberDouble === "number") {
      const s = String(record.$numberDouble);
      return {
        wrapperKey: "$numberDouble",
        bsonType: "Double",
        displayValue: s,
        editValue: s,
      };
    }
    if (typeof record.$uuid === "string") {
      return {
        wrapperKey: "$uuid",
        bsonType: "UUID",
        displayValue: record.$uuid,
        editValue: record.$uuid,
      };
    }
    if (
      typeof record.$binary === "object" &&
      record.$binary !== null &&
      "base64" in record.$binary
    ) {
      const bin = record.$binary as Record<string, unknown>;
      const b64 = typeof bin.base64 === "string" ? bin.base64 : "";
      const sub = typeof bin.subType === "string" ? bin.subType : "00";
      return {
        wrapperKey: "$binary",
        bsonType: "Binary",
        displayValue: `Binary(${sub}, ${b64})`,
        editValue: b64,
      };
    }
    if (typeof record.$timestamp === "object" && record.$timestamp !== null) {
      const ts = record.$timestamp as Record<string, unknown>;
      const s = `${String(ts.t ?? 0)}:${String(ts.i ?? 0)}`;
      return {
        wrapperKey: "$timestamp",
        bsonType: "Timestamp",
        displayValue: s,
        editValue: s,
      };
    }
    if (record.$minKey === 1 || record.$minKey === true) {
      return {
        wrapperKey: "$minKey",
        bsonType: "MinKey",
        displayValue: "MinKey",
        editValue: "MinKey",
      };
    }
    if (record.$maxKey === 1 || record.$maxKey === true) {
      return {
        wrapperKey: "$maxKey",
        bsonType: "MaxKey",
        displayValue: "MaxKey",
        editValue: "MaxKey",
      };
    }
    if (record.$undefined === true || record.$undefined === 1) {
      return {
        wrapperKey: "$undefined",
        bsonType: "Undefined",
        displayValue: "undefined",
        editValue: "undefined",
      };
    }
    if (typeof record.$symbol === "string") {
      return {
        wrapperKey: "$symbol",
        bsonType: "Symbol",
        displayValue: record.$symbol,
        editValue: record.$symbol,
      };
    }
    if (typeof record.$code === "string") {
      return {
        wrapperKey: "$code",
        bsonType: "Code",
        displayValue: record.$code,
        editValue: record.$code,
      };
    }
  } else if (
    keys.length === 2 &&
    typeof record.$regex === "string" &&
    typeof record.$options === "string"
  ) {
    const s = `/${record.$regex}/${record.$options}`;
    return {
      wrapperKey: "$regex",
      bsonType: "Regex",
      displayValue: s,
      editValue: s,
    };
  }

  return null;
}

export function rebuildExtendedJsonScalar(original: unknown, editedText: string): unknown {
  const trimmed = editedText.trim();
  if (trimmed === "null" || trimmed === "NULL") {
    return null;
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through to scalar wrapper reconstruction
    }
  }

  const info = unwrapExtendedJsonScalar(original);
  if (!info) {
    return undefined;
  }

  switch (info.wrapperKey) {
    case "$oid":
      return { $oid: trimmed };
    case "$date":
      return { $date: trimmed };
    case "$numberDecimal":
      return { $numberDecimal: trimmed };
    case "$numberLong":
      return { $numberLong: trimmed };
    case "$numberInt":
      return { $numberInt: trimmed };
    case "$numberDouble":
      return { $numberDouble: trimmed };
    case "$uuid":
      return { $uuid: trimmed };
    case "$binary": {
      const origBin = (original as Record<string, unknown>).$binary as
        | Record<string, unknown>
        | undefined;
      return {
        $binary: {
          base64: trimmed,
          subType: typeof origBin?.subType === "string" ? origBin.subType : "00",
        },
      };
    }
    case "$timestamp": {
      const [tStr, iStr] = trimmed.split(":");
      return {
        $timestamp: {
          t: Number(tStr) || 0,
          i: Number(iStr) || 0,
        },
      };
    }
    case "$regex": {
      const match = /^\/(.*)\/([a-z]*)$/i.exec(trimmed);
      if (match) {
        return { $regex: match[1], $options: match[2] };
      }
      const origOpts = (original as Record<string, unknown>).$options;
      return {
        $regex: trimmed,
        $options: typeof origOpts === "string" ? origOpts : "",
      };
    }
    case "$symbol":
      return { $symbol: editedText };
    case "$code":
      return { $code: editedText };
    case "$minKey":
      return { $minKey: 1 };
    case "$maxKey":
      return { $maxKey: 1 };
    case "$undefined":
      return { $undefined: true };
    default:
      return undefined;
  }
}

export function formatDocPkDisplay(pkValue: unknown): string {
  if (pkValue === undefined || pkValue === null) {
    return "";
  }
  const scalar = unwrapExtendedJsonScalar(pkValue);
  if (scalar) {
    return scalar.displayValue;
  }
  if (
    typeof pkValue === "string" ||
    typeof pkValue === "number" ||
    typeof pkValue === "boolean"
  ) {
    return String(pkValue);
  }
  return JSON.stringify(pkValue);
}

export function serializeDocPkKey(pkValue: unknown): string {
  if (pkValue === undefined || pkValue === null) {
    return "";
  }
  return JSON.stringify(pkValue);
}

export function deserializeDocPkKey(serializedKey: string): unknown {
  if (!serializedKey) {
    return "";
  }
  try {
    return JSON.parse(serializedKey);
  } catch {
    return serializedKey;
  }
}
