import { describe, expect, it } from "vitest";
import { translations } from "./mapping";

// A parenthetical made only of Latin words (with at least one lowercase letter) is usually an
// English gloss of the Vietnamese before it, e.g. "Mô hình (Model)". All-caps acronyms and
// keywords such as (AND), (DDL) or (UTF-8 BOM) do not match.
const ENGLISH_GLOSS = /\(([A-Za-z0-9][A-Za-z0-9 &/-]*)\)/g;

// Units, key names and product names that read the same in both languages.
const ALLOWED = new Set(["px", "Esc", "Enter", "Anthropic"]);

describe("Vietnamese translations", () => {
  it("do not append an English gloss in parentheses", () => {
    const offenders = Object.entries(translations.vi as Record<string, string>).flatMap(([key, value]) =>
      [...value.matchAll(ENGLISH_GLOSS)]
        .map((m) => m[1])
        .filter((inner) => /[a-z]/.test(inner) && !ALLOWED.has(inner))
        .map((inner) => `${key}: (${inner})`),
    );
    expect(offenders).toEqual([]);
  });
});
