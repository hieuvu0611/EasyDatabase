import { describe, expect, it } from "vitest";
import { formatCellValue } from "./DataDiffPanel";

describe("data comparison money display", () => {
  it("shows locale-independent money values without internal transfer metadata", () => {
    expect(formatCellValue({ $easydatabase_money: { kind: "scalar", value: "1250" } }, "postgres")).toBe("1250");
    expect(formatCellValue({ $easydatabase_money: { kind: "array", value: "[0:1]={1,2}" } }, "postgres")).toBe("[0:1]={1,2}");
    expect(formatCellValue({ $easydatabase_money: { kind: "scalar", value: "1250" } }, "mongodb")).toBe('{"$easydatabase_money":{"kind":"scalar","value":"1250"}}');
    expect(formatCellValue({ other: 1 })).toBe('{"other":1}');
  });

  it("shows nested composite and range values without transfer metadata", () => {
    const money = (value: string) => ({ $easydatabase_money: { kind: "scalar", value } });
    const range = { $ed_money_range: { name: "money_range", namespace: null, empty: false, lower: money("10"), upper: money("30"), lower_inc: true, upper_inc: false } };
    const composite = { $ed_composite: { name: "pair", namespace: null, fields: [money("1250"), "note", range] } };
    expect(formatCellValue(composite, "postgres")).toBe("(1250, note, [10, 30))");
    expect(formatCellValue({ $ed_money_range: { ...range.$ed_money_range, empty: true } }, "postgres")).toBe("empty");
    expect(formatCellValue(range, "mongodb")).toBe(JSON.stringify(range));
  });
});
