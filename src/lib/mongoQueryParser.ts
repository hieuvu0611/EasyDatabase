/**
 * Safely parses MongoDB Shell filter syntax (supporting constructors like ObjectId, ISODate, UUID, RegExp etc.)
 * and converts it into standard MongoDB Extended JSON (EJSON) format.
 * 
 * E.g., `{ _id: ObjectId("507f1f77bcf86cd799439011") }` becomes `{"_id": {"$oid": "507f1f77bcf86cd799439011"}}`
 */
export const parseMongoQuery = (queryStr: string): any => {
  if (!queryStr || !queryStr.trim()) return {};

  // Define constructors that return EJSON objects when evaluated
  const ObjectId = (id: string) => ({ $oid: id });
  const ISODate = (dateStr: string) => ({ $date: dateStr });
  const NumberInt = (val: any) => val;
  const NumberLong = (val: any) => ({ $numberLong: String(val) });
  const NumberDecimal = (val: any) => ({ $numberDecimal: String(val) });
  const Double = (val: any) => ({ $numberDouble: String(val) });
  const Decimal128 = (val: any) => ({ $numberDecimal: String(val) });
  const UUID = (val: string) => ({ $uuid: val });
  const BinData = (type: number, base64: string) => ({ $binary: { base64, subType: type.toString(16).padStart(2, "0") } });
  const Timestamp = (t: number, i: number) => ({ $timestamp: { t, i } });
  const MinKey = () => ({ $minKey: 1 });
  const MaxKey = () => ({ $maxKey: 1 });

  // Create a function block to evaluate the query in a context with these constructors defined
  const fnBody = `
    const ObjectId = ${ObjectId.toString()};
    const ISODate = ${ISODate.toString()};
    const NumberInt = ${NumberInt.toString()};
    const NumberLong = ${NumberLong.toString()};
    const NumberDecimal = ${NumberDecimal.toString()};
    const Double = ${Double.toString()};
    const Decimal128 = ${Decimal128.toString()};
    const UUID = ${UUID.toString()};
    const BinData = ${BinData.toString()};
    const Timestamp = ${Timestamp.toString()};
    const MinKey = ${MinKey.toString()};
    const MaxKey = ${MaxKey.toString()};
    return (${queryStr});
  `;

  try {
    const parsedObj = new Function(fnBody)();

    // Serialize Regex and Date objects to EJSON format recursively
    const serializeRegexAndDates = (obj: any): any => {
      if (obj instanceof RegExp) {
        return { $regex: obj.source, $options: obj.flags };
      }
      if (obj instanceof Date) {
        return { $date: obj.toISOString() };
      }
      if (Array.isArray(obj)) {
        return obj.map(serializeRegexAndDates);
      }
      if (obj !== null && typeof obj === 'object') {
        // If it's already an EJSON constructor result (e.g. $oid, $date), return as is
        if ('$oid' in obj || '$date' in obj || '$numberLong' in obj || '$numberDecimal' in obj || '$numberDouble' in obj || '$uuid' in obj || '$binary' in obj || '$timestamp' in obj || '$minKey' in obj || '$maxKey' in obj) {
          return obj;
        }
        const res: any = {};
        for (const k in obj) {
          res[k] = serializeRegexAndDates(obj[k]);
        }
        return res;
      }
      return obj;
    };

    return serializeRegexAndDates(parsedObj);
  } catch (e) {
    throw new Error(`Failed to parse MongoDB query: ${e}`);
  }
};

/**
 * Converts a MongoDB Extended JSON (EJSON) object back into user-friendly MongoDB Shell syntax.
 * E.g., `{"_id": {"$oid": "507f1f77bcf86cd799439011"}}` becomes `{ _id: ObjectId("507f1f77bcf86cd799439011") }`
 */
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
      if (k === "$numberLong") return `NumberLong(${val[k]})`;
      if (k === "$numberDecimal") return `NumberDecimal(${JSON.stringify(val[k])})`;
      if (k === "$numberDouble") return `Double(${val[k]})`;
      if (k === "$numberInt") return `NumberInt(${val[k]})`;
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
