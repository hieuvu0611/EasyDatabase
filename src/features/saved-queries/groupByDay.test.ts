import { describe, it, expect } from "vitest";
import { dayBucket, groupByDay } from "./groupByDay";

const NOW = new Date(2026, 9, 24, 12, 0, 0);

describe("groupByDay", () => {
  it("buckets today and yesterday", () => {
    expect(dayBucket(new Date(2026, 9, 24, 1).toISOString(), NOW)).toBe("today");
    expect(dayBucket(new Date(2026, 9, 23, 23).toISOString(), NOW)).toBe("yesterday");
  });

  it("returns unknown for invalid dates", () => {
    expect(dayBucket("nope", NOW)).toBe("unknown");
  });

  it("groups newest first and keeps one group per day", () => {
    const items = [
      { id: "a", at: new Date(2026, 9, 24, 9).toISOString() },
      { id: "b", at: new Date(2026, 9, 22, 9).toISOString() },
      { id: "c", at: new Date(2026, 9, 24, 10).toISOString() },
    ];
    const groups = groupByDay(items, (i) => i.at, NOW);
    expect(groups).toHaveLength(2);
    expect(groups[0].items.map((i) => i.id)).toEqual(["c", "a"]);
  });
});
