import { describe, it, expect } from "vitest";
import { parseQuery, scoreText, rankResults, PER_GROUP_LIMIT } from "./paletteSearch";
import type { Searchable } from "./paletteTypes";

const item = (category: Searchable["category"], label: string, extra: Partial<Searchable> = {}): Searchable => ({ category, label, ...extra });

describe("parseQuery", () => {
  it("extracts a category prefix and keeps the rest as term", () => {
    expect(parseQuery("/t users")).toEqual({ category: "tables", term: "users" });
    expect(parseQuery("/t")).toEqual({ category: "tables", term: "" });
  });
  it("ignores unknown prefixes and words that merely start with a prefix letter", () => {
    expect(parseQuery("/tmp")).toEqual({ category: null, term: "/tmp" });
    expect(parseQuery("/x foo")).toEqual({ category: null, term: "/x foo" });
    expect(parseQuery("  users ")).toEqual({ category: null, term: "users" });
  });
});

describe("scoreText", () => {
  it("orders exact > prefix > word boundary > substring > subsequence", () => {
    const exact = scoreText("user", "user")!;
    const prefix = scoreText("user", "users")!;
    const boundary = scoreText("user", "app_users")!;
    const substring = scoreText("user", "superuser")!;
    const fuzzy = scoreText("usr", "users")!;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(boundary);
    expect(boundary).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(fuzzy);
  });
  it("returns null when nothing matches or fuzzy is disabled", () => {
    expect(scoreText("xyz", "users")).toBeNull();
    expect(scoreText("usr", "users", false)).toBeNull();
  });
  it("is case-insensitive", () => {
    expect(scoreText("USERS", "users")).toBe(scoreText("users", "users"));
  });
});

describe("rankResults", () => {
  it("sorts matches by relevance within a group", () => {
    const r = rankResults([item("tables", "superusers"), item("tables", "users")], { category: null, term: "users" }, "all");
    expect(r.groups[0].items.map((i) => i.label)).toEqual(["users", "superusers"]);
  });
  it("caps each group in the all view and reports the total", () => {
    const many = Array.from({ length: 20 }, (_, i) => item("tables", `t${i}`));
    const r = rankResults(many, { category: null, term: "" }, "all");
    expect(r.groups[0].items).toHaveLength(PER_GROUP_LIMIT);
    expect(r.groups[0].total).toBe(20);
  });
  it("keeps the best matches even when they appear after the group limit", () => {
    const many = Array.from({ length: 30 }, (_, i) => item("tables", `xuser${i}`));
    const exact = item("tables", "user");
    const r = rankResults([...many, exact], { category: null, term: "user" }, "all");
    expect(r.groups[0].items[0]).toBe(exact);
    expect(r.groups[0].items).toHaveLength(PER_GROUP_LIMIT);
    expect(r.groups[0].total).toBe(31);
    expect(r.counts.all).toBe(31);
  });
  it("hides columns until the user types", () => {
    const items = [item("columns", "users.email")];
    expect(rankResults(items, { category: null, term: "" }, "all").groups).toHaveLength(0);
    expect(rankResults(items, { category: null, term: "email" }, "all").groups).toHaveLength(1);
  });
  it("counts matches per category for the current term, independent of the selected category", () => {
    const items = [item("tables", "users"), item("snippets", "users report"), item("tables", "orders")];
    const r = rankResults(items, { category: null, term: "users" }, "tables");
    expect(r.counts).toMatchObject({ all: 2, tables: 1, snippets: 1 });
    expect(r.groups.map((g) => g.category)).toEqual(["tables"]);
  });
  it("lets a prefix override the selected category", () => {
    const items = [item("tables", "users"), item("snippets", "users")];
    const r = rankResults(items, { category: "snippets", term: "users" }, "tables");
    expect(r.groups.map((g) => g.category)).toEqual(["snippets"]);
  });
  it("matches description by substring only", () => {
    const items = [item("history", "q", { description: "select * from users", fuzzy: false })];
    expect(rankResults(items, { category: null, term: "from users" }, "all").groups).toHaveLength(1);
    expect(rankResults(items, { category: null, term: "sfu" }, "all").groups).toHaveLength(0);
  });
});
