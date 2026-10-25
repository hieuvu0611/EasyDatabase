import { describe, it, expect } from "vitest";
import { columnOffsets, computeColumnRange, nextColumnRange } from "./columnWindow";

// 10 columns of 100px -> offsets 0,100,...,1000
const offsets = columnOffsets(Array.from({ length: 10 }, () => 100));

describe("columnOffsets", () => {
  it("returns n+1 prefix sums", () => {
    expect(columnOffsets([50, 100, 25])).toEqual([0, 50, 150, 175]);
  });
});

describe("computeColumnRange", () => {
  it("covers exactly the columns intersecting the viewport when there is no overscan", () => {
    expect(computeColumnRange(offsets, 0, 250, 0)).toEqual({ start: 0, end: 3 });
    expect(computeColumnRange(offsets, 150, 200, 0)).toEqual({ start: 1, end: 4 });
  });

  it("extends the range by the overscan distance on both sides", () => {
    expect(computeColumnRange(offsets, 400, 200, 150)).toEqual({ start: 2, end: 8 });
  });

  it("clamps to the column bounds", () => {
    expect(computeColumnRange(offsets, 900, 500, 300)).toEqual({ start: 6, end: 10 });
    expect(computeColumnRange(offsets, -50, 100, 0)).toEqual({ start: 0, end: 1 });
  });

  it("returns an empty range when there are no columns", () => {
    expect(computeColumnRange([0], 0, 500, 100)).toEqual({ start: 0, end: 0 });
  });

  it("returns an empty range when scrolled past every column", () => {
    expect(computeColumnRange(offsets, 5000, 200, 0)).toEqual({ start: 10, end: 10 });
  });
});

describe("nextColumnRange", () => {
  const prev = computeColumnRange(offsets, 400, 200, 200); // columns 2..8 -> px 200..800

  it("keeps the previous range while the viewport plus half the overscan stays inside it", () => {
    // needs [350 - 100, 550 + 100] = [250, 650] ⊂ [200, 800]
    expect(nextColumnRange(prev, offsets, 350, 200, 200)).toBe(prev);
  });

  it("recomputes with the full overscan once the viewport nears an edge of the range", () => {
    // needs [550, 850]: 850 > 800 -> recompute around the new position
    expect(nextColumnRange(prev, offsets, 650, 200, 200)).toEqual({ start: 4, end: 10 });
  });

  it("keeps a range that already reaches the content edge", () => {
    const atEnd = computeColumnRange(offsets, 800, 200, 200); // 6..10
    expect(nextColumnRange(atEnd, offsets, 790, 200, 200)).toBe(atEnd);
  });

  it("recomputes when the column list shrank below the previous range", () => {
    const fewer = columnOffsets([100, 100, 100]);
    expect(nextColumnRange(prev, fewer, 0, 200, 200)).toEqual({ start: 0, end: 3 });
  });
});
