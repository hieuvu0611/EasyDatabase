import { describe, it, expect } from "vitest";
import { parseErrorLocation } from "./errorLocation";

describe("parseErrorLocation", () => {
  it("returns null when message has no location data", () => {
    expect(parseErrorLocation("connection refused", "SELECT 1")).toBeNull();
  });

  it("maps a 1-based position to the offending word", () => {
    const r = parseErrorLocation("syntax error at position: 10", "SELECT * FORM t");
    expect(r).toMatchObject({ from: 9, to: 13, line: 1, col: 10 });
  });

  it("finds the near token in the executed text", () => {
    const text = "SELECT *\nFORM users";
    const r = parseErrorLocation('syntax error at or near "FORM"', text);
    expect(r).toMatchObject({ from: 9, to: 13, line: 2, col: 1 });
  });

  it("uses MySQL 'at line N' to narrow the near token", () => {
    const text = "SELECT 1;\nSELEC 2";
    const r = parseErrorLocation("You have an error near 'SELEC 2' at line 2", text);
    expect(r).toMatchObject({ from: 10, line: 2, col: 1 });
  });

  it("underlines the whole line when only a line number is known", () => {
    const r = parseErrorLocation("error at line 2", "a\nbcd\ne");
    expect(r).toMatchObject({ from: 2, to: 5, line: 2, col: 1 });
  });
});
