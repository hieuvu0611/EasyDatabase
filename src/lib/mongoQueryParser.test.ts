import { afterEach, describe, expect, it } from "vitest";
import { ejsonToMongoShell, parseMongoQuery } from "./mongoQueryParser";

describe("MongoDB filter parsing", () => {
  afterEach(() => {
    delete (globalThis as typeof globalThis & { mongoParserProbe?: boolean }).mongoParserProbe;
  });

  it("parses shell literals and EJSON constructors without executing code", () => {
    expect(parseMongoQuery(`{ _id: ObjectId("507f1f77bcf86cd799439011"), amount: NumberDecimal("12.50"), nested: [true, null, -2], name: /ab/i }`)).toEqual({
      _id: { $oid: "507f1f77bcf86cd799439011" }, amount: { $numberDecimal: "12.50" }, nested: [true, null, -2], name: { $regex: "ab", $options: "i" },
    });
  });

  it("does not execute expressions embedded in a filter", () => {
    expect(() => parseMongoQuery(`{ value: (globalThis.mongoParserProbe = true) }`)).toThrow();
    expect((globalThis as typeof globalThis & { mongoParserProbe?: boolean }).mongoParserProbe).toBeUndefined();
  });

  it("preserves large integer literals passed to NumberLong", () => {
    expect(parseMongoQuery(`{ value: NumberLong(9223372036854775807) }`)).toEqual({ value: { $numberLong: "9223372036854775807" } });
    expect(parseMongoQuery(ejsonToMongoShell({ value: { $numberLong: "-9223372036854775808" } }))).toEqual({ value: { $numberLong: "-9223372036854775808" } });
  });

  it("accepts safe date constructor forms and preserves extended JSON dates", () => {
    expect(parseMongoQuery("{at: new Date(1700000000000)}")).toEqual({ at: { $date: 1700000000000 } });
    expect(parseMongoQuery("{at: new Date(1.5)}")).toEqual({ at: { $date: 1 } });
    for (const at of [1700000000000, { $numberLong: "1700000000000" }]) {
      expect(parseMongoQuery(ejsonToMongoShell({ at: { $date: at } }))).toEqual({ at: { $date: at } });
    }
    expect(Date.parse((parseMongoQuery("{at: ISODate()}") as { at: { $date: string } }).at.$date)).not.toBeNaN();
    expect(() => parseMongoQuery("{at: Date({bad: 1})}")).toThrow();
  });

  it("preserves MongoDB regular expressions that are not JavaScript literals", () => {
    const filter = { path: { $regex: "^a/b\\d+$", $options: "ix" } };
    expect(parseMongoQuery(ejsonToMongoShell(filter))).toEqual(filter);
  });

  it("handles constructors and own properties without changing prototypes", () => {
    const result = parseMongoQuery(`{ "__proto__": { safe: true }, binary: BinData(128, "YWJj"), at: Timestamp(1, 2), rx: RegExp("a/b", "i") }`);
    expect(result).toEqual(Object.fromEntries([
      ["__proto__", { safe: true }],
      ["binary", { $binary: { base64: "YWJj", subType: "80" } }],
      ["at", { $timestamp: { t: 1, i: 2 } }],
      ["rx", { $regex: "a\\/b", $options: "i" }],
    ]));
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });

  it.each(["NumberInt(2147483648)", "BinData(-1, 'abc')", "Timestamp(1, -1)", "NumberLong(1.5)", "undefined", "[...[]]"])("rejects invalid values: %s", (query) => {
    expect(() => parseMongoQuery(query)).toThrow();
  });

  it.each(["({}).constructor.constructor('return 1')()", "{ ...{ a: 1 } }", "{ [globalThis.x]: 1 }", "{ get value() { return 1 } }"])("rejects executable or dynamic syntax: %s", (query) => {
    expect(() => parseMongoQuery(query)).toThrow();
  });
});
