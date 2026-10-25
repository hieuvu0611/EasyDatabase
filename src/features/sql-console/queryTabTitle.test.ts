import { describe, it, expect } from "vitest";
import { nextQueryTitle } from "./queryTabTitle";

describe("nextQueryTitle", () => {
  it("fills the first gap instead of duplicating an existing title", () => {
    expect(nextQueryTitle([{ title: "Query 1" }, { title: "Query 3" }])).toBe("Query 2");
    expect(nextQueryTitle([{ title: "Query 1" }, { title: "Query 2" }])).toBe("Query 3");
    expect(nextQueryTitle([])).toBe("Query 1");
  });
});
