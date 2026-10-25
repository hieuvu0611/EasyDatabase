import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { extractStatementsFromDoc, sqlLinter } from "./SqlConsoleShell";

function mockViewWithDoc(text: string): EditorView {
  const state = EditorState.create({ doc: text });
  return { state } as unknown as EditorView;
}

describe("SqlConsoleShell large-document performance guards", () => {
  it("extractStatementsFromDoc stops early when stopAfterCursor is reached", () => {
    // Build 5,000 statements
    const statements = Array.from({ length: 5000 }, (_, i) => `SELECT ${i} FROM users`).join(";\n") + ";";
    const cursorInSecondStatement = "SELECT 0 FROM users;\nSELECT 1".length;

    const extracted = extractStatementsFromDoc(statements, cursorInSecondStatement);
    // Should stop right after the 2nd statement instead of parsing all 5,000 statements
    expect(extracted.length).toBe(2);
    expect(extracted[1].text).toBe("SELECT 1 FROM users");
  });

  it("extractStatementsFromDoc parses all statements when stopAfterCursor is omitted", () => {
    const doc = "SELECT 1;\n-- comment with ; inside\nSELECT 'a;b';\nSELECT 3";
    const extracted = extractStatementsFromDoc(doc);
    expect(extracted.map((s) => s.text)).toEqual([
      "SELECT 1",
      "-- comment with ; inside\nSELECT 'a;b'",
      "SELECT 3",
    ]);
  });

  it("extractStatementsFromDoc trims leading whitespace from statement.from so cursor distance is accurate", () => {
    const doc = "SELECT 1;   \n\n   SELECT 2;";
    const extracted = extractStatementsFromDoc(doc);
    expect(extracted).toEqual([
      { text: "SELECT 1", from: 0, to: 8 },
      { text: "SELECT 2", from: 17, to: 25 },
    ]);
  });

  it("sqlLinter skips documents larger than 50,000 characters to prevent scroll/paste lag", () => {
    const hugeQuery = ("SELECT * FROM large_table WHERE DATE(created_at) = '2026-01-01';\n").repeat(1000);
    expect(hugeQuery.length).toBeGreaterThan(50_000);

    const diagnostics = sqlLinter(mockViewWithDoc(hugeQuery));
    expect(diagnostics).toEqual([]);
  });

  it("sqlLinter caps diagnostics at 50 for medium documents with many warnings", () => {
    const manySelectAll = ("SELECT * FROM t;\n").repeat(120);
    expect(manySelectAll.length).toBeLessThan(50_000);

    const diagnostics = sqlLinter(mockViewWithDoc(manySelectAll));
    expect(diagnostics.length).toBe(50);
  });
});
