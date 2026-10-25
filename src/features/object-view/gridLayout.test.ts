import { describe, it, expect } from "vitest";
import { rowHeightPx } from "./gridLayout";

describe("rowHeightPx", () => {
  it("is 22px at the default 12px root font (18px content + 3px padding + 1px border)", () => {
    expect(rowHeightPx(12)).toBe(22);
  });

  it("grows with the icon button once 15px + 0.25rem exceeds the 18px minimum", () => {
    expect(rowHeightPx(16)).toBe(19 + 4 + 1);
  });

  it("follows the text line height at large fonts", () => {
    expect(rowHeightPx(24)).toBe(24 + 6 + 1);
  });

  it("scales row height independently when tableFontPx is larger than rootFontPx", () => {
    // 12px root font (0.25rem = 3px padding), 20px table font -> 20 + 3 + 1 = 24px
    expect(rowHeightPx(12, 20)).toBe(24);
  });
});
