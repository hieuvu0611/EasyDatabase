import { describe, expect, it } from "vitest";
import { defaultFileName, swapExtension } from "./exportPaths";

describe("defaultFileName", () => {
  it("uses the table name and format extension", () => {
    expect(defaultFileName("users", "jsonl")).toBe("users.jsonl");
  });
});

describe("swapExtension", () => {
  it("replaces the old format extension", () => {
    expect(swapExtension("/tmp/users.csv", "csv", "json")).toBe("/tmp/users.json");
  });

  it("matches the extension case-insensitively", () => {
    expect(swapExtension("C:\\out\\USERS.CSV", "csv", "jsonl")).toBe("C:\\out\\USERS.jsonl");
  });

  it("swaps to the sql extension", () => {
    expect(swapExtension("/tmp/users.csv", "csv", "sql")).toBe("/tmp/users.sql");
  });

  it("leaves paths with a custom extension untouched", () => {
    expect(swapExtension("/tmp/users.txt", "csv", "json")).toBe("/tmp/users.txt");
  });
});
