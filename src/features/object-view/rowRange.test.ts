import { describe, it, expect } from "vitest";
import { blockAlignedIndexes } from "./rowRange";

const range = (startIndex: number, endIndex: number, count = 500, overscan = 10) => ({ startIndex, endIndex, count, overscan });

describe("blockAlignedIndexes", () => {
  it("snaps the overscanned range outward to block boundaries", () => {
    // visible 25..60, overscan 10 -> 15..70 -> blocks of 10 -> 10..79
    const idx = blockAlignedIndexes(range(25, 60), 10);
    expect(idx[0]).toBe(10);
    expect(idx[idx.length - 1]).toBe(79);
    expect(idx).toHaveLength(70);
  });

  it("returns the same indexes while the visible range moves within a block", () => {
    expect(blockAlignedIndexes(range(26, 61), 10)).toEqual(blockAlignedIndexes(range(29, 64), 10));
  });

  it("clamps to [0, count)", () => {
    const idx = blockAlignedIndexes(range(0, 30, 35), 10);
    expect(idx[0]).toBe(0);
    expect(idx[idx.length - 1]).toBe(34);
  });

  it("returns nothing for an empty list", () => {
    expect(blockAlignedIndexes(range(0, -1, 0), 10)).toEqual([]);
  });
});
