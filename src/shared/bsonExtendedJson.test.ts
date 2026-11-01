import { describe, expect, it } from "vitest";
import {
  deserializeDocPkKey,
  formatDocPkDisplay,
  rebuildExtendedJsonScalar,
  serializeDocPkKey,
  unwrapExtendedJsonScalar,
} from "./bsonExtendedJson";

describe("bsonExtendedJson", () => {
  it("unwraps and rebuilds Extended JSON scalar wrappers without degrading types", () => {
    const oid = { $oid: "507f1f77bcf86cd799439011" };
    expect(unwrapExtendedJsonScalar(oid)).toEqual({
      wrapperKey: "$oid",
      bsonType: "ObjectId",
      displayValue: "507f1f77bcf86cd799439011",
      editValue: "507f1f77bcf86cd799439011",
    });
    expect(rebuildExtendedJsonScalar(oid, "507f1f77bcf86cd799439022")).toEqual({
      $oid: "507f1f77bcf86cd799439022",
    });

    const dec = { $numberDecimal: "12345.67890123456789" };
    expect(unwrapExtendedJsonScalar(dec)?.bsonType).toBe("Decimal128");
    expect(rebuildExtendedJsonScalar(dec, "99.95")).toEqual({
      $numberDecimal: "99.95",
    });

    const dateObj = { $date: "2026-07-09T18:00:00.000Z" };
    expect(unwrapExtendedJsonScalar(dateObj)?.bsonType).toBe("Date");
    expect(rebuildExtendedJsonScalar(dateObj, "2026-08-01T00:00:00.000Z")).toEqual({
      $date: "2026-08-01T00:00:00.000Z",
    });

    const longObj = { $numberLong: "9007199254740993" };
    expect(unwrapExtendedJsonScalar(longObj)?.bsonType).toBe("Int64");
    expect(rebuildExtendedJsonScalar(longObj, "9007199254740999")).toEqual({
      $numberLong: "9007199254740999",
    });

    const doubleObj = { $numberDouble: "5.0" };
    expect(unwrapExtendedJsonScalar(doubleObj)?.bsonType).toBe("Double");
    expect(rebuildExtendedJsonScalar(doubleObj, "10.0")).toEqual({
      $numberDouble: "10.0",
    });

    const uuidObj = { $uuid: "550e8400-e29b-41d4-a716-446655440000" };
    expect(unwrapExtendedJsonScalar(uuidObj)?.bsonType).toBe("UUID");

    const binObj = { $binary: { base64: "AQID", subType: "80" } };
    expect(unwrapExtendedJsonScalar(binObj)).toEqual({
      wrapperKey: "$binary",
      bsonType: "Binary",
      displayValue: "Binary(80, AQID)",
      editValue: "AQID",
    });
    expect(rebuildExtendedJsonScalar(binObj, "BAUG")).toEqual({
      $binary: { base64: "BAUG", subType: "80" },
    });

    const regexObj = { $regex: "^ord_[0-9]+$", $options: "im" };
    expect(unwrapExtendedJsonScalar(regexObj)?.displayValue).toBe("/^ord_[0-9]+$/im");
    expect(rebuildExtendedJsonScalar(regexObj, "/^usr_[0-9]+$/i")).toEqual({
      $regex: "^usr_[0-9]+$",
      $options: "i",
    });
  });

  it("does not treat regular nested documents as Extended JSON scalars", () => {
    expect(unwrapExtendedJsonScalar({ name: "Alice" })).toBeNull();
    expect(unwrapExtendedJsonScalar({ $oid: "507f1f77bcf86cd799439011", extra: 1 })).toBeNull();
    expect(unwrapExtendedJsonScalar([1, 2, 3])).toBeNull();
  });

  it("serializes, deserializes, and formats typed document primary keys losslessly", () => {
    const oidPk = { $oid: "507f1f77bcf86cd799439011" };
    const intPk = 42;
    const strPk = "42";
    const uuidPk = { $uuid: "550e8400-e29b-41d4-a716-446655440000" };

    expect(formatDocPkDisplay(oidPk)).toBe("507f1f77bcf86cd799439011");
    expect(formatDocPkDisplay(intPk)).toBe("42");
    expect(formatDocPkDisplay(uuidPk)).toBe("550e8400-e29b-41d4-a716-446655440000");

    expect(serializeDocPkKey(intPk)).not.toBe(serializeDocPkKey(strPk));
    expect(deserializeDocPkKey(serializeDocPkKey(oidPk))).toEqual(oidPk);
    expect(deserializeDocPkKey(serializeDocPkKey(intPk))).toBe(42);
    expect(deserializeDocPkKey(serializeDocPkKey(strPk))).toBe("42");
    expect(deserializeDocPkKey(serializeDocPkKey(uuidPk))).toEqual(uuidPk);
  });
});
