import { describe, it, expect } from "vitest";
import { createPaletteRanker, parseQuery, rankResults, scoreText } from "./paletteSearch";
import { analyzeText, prefixEditDistance } from "./searchText";
import type { Searchable } from "./paletteTypes";

const item = (category: Searchable["category"], label: string, extra: Partial<Searchable> = {}): Searchable => ({ category, label, ...extra });
const labels = (items: Searchable[], term: string) =>
  rankResults(items, parseQuery(term), "all").groups.flatMap((g) => g.items.map((i) => i.label));

describe("analyzeText", () => {
  it("folds case and accents, including Vietnamese đ", () => {
    expect(analyzeText("Đơn_Hàng").text).toBe("don_hang");
    expect(analyzeText("İstanbul").tokens).toEqual(["istanbul"]);
  });
  it("splits words on separators and camelCase and keeps initials", () => {
    expect(analyzeText("orderItems.created_at")).toEqual({ text: "orderitems.created_at", tokens: ["order", "items", "created", "at"], initials: "oica" });
    expect(analyzeText("v2Users-log").tokens).toEqual(["v2", "users", "log"]);
  });
});

describe("prefixEditDistance", () => {
  it("counts a transposition as one edit against the closest prefix", () => {
    expect(prefixEditDistance("usre", "users", 1)).toBe(1);
    expect(prefixEditDistance("usres", "users", 1)).toBe(1);
    expect(prefixEditDistance("user", "users", 1)).toBe(0);
    expect(prefixEditDistance("xyz", "users", 1)).toBeGreaterThan(1);
  });
});

describe("database-style search", () => {
  it("matches several words in any order across the label (AND)", () => {
    const items = [item("columns", "users.email"), item("columns", "orders.id"), item("columns", "users.id")];
    expect(labels(items, "user email")).toEqual(["users.email"]);
    expect(labels(items, "email user")).toEqual(["users.email"]);
    expect(labels(items, "order id")).toEqual(["orders.id"]);
    expect(labels(items, "user missing")).toEqual([]);
  });

  it("ranks words in typed order above the same words reversed", () => {
    expect(labels([item("tables", "email_users"), item("tables", "users_email")], "users email")).toEqual(["users_email", "email_users"]);
  });

  it("matches words across fields, like cross_fields", () => {
    const items = [item("tables", "users", { description: "Table · prod › public" }), item("tables", "users", { description: "Table · dev › public" })];
    expect(rankResults(items, parseQuery("users prod"), "all").counts.all).toBe(1);
  });

  it("ignores accents in both the query and the data", () => {
    expect(scoreText("cafe", "café")).not.toBeNull();
    expect(scoreText("don hang", "đơn_hàng")).not.toBeNull();
    expect(scoreText("Đơn", "don_hang")).not.toBeNull();
  });

  it("supports ILIKE wildcards % and * while keeping _ literal", () => {
    expect(scoreText("us%mail", "users.email")).not.toBeNull();
    expect(scoreText("ord*id", "orders.user_id")).not.toBeNull();
    expect(scoreText("us%xyz", "users.email")).toBeNull();
    // `_` is not a single-char wildcard; only typo tolerance (1 edit) may still match it.
    expect(scoreText("user_id", "userxid", false)).toBeNull();
    expect(scoreText("user_id", "userxid")).toBeLessThan(scoreText("user_id", "orders.user_id")!);
    expect(scoreText("user_id", "orders.user_id")).not.toBeNull();
  });

  it("treats a lone wildcard as an empty query", () => {
    const items = [item("tables", "users"), item("columns", "users.id")];
    expect(rankResults(items, parseQuery("%"), "all")).toEqual(rankResults(items, parseQuery(""), "all"));
  });

  it("matches one character only at the start of a word", () => {
    const items = [item("tables", "users"), item("tables", "email_log"), item("columns", "users.email")];
    expect(labels(items, "e")).toEqual(["email_log", "users.email"]);
  });

  it("tolerates typos (Damerau, first letter fixed) on names but not on columns or SQL text", () => {
    expect(labels([item("tables", "users")], "usre")).toEqual(["users"]);
    expect(labels([item("tables", "users")], "usres")).toEqual(["users"]);
    expect(labels([item("tables", "users")], "sures")).toEqual([]);
    expect(labels([item("tables", "us")], "usx")).toEqual(["us"]);
    expect(labels([item("columns", "orders.email")], "emial")).toEqual([]);
    expect(labels([item("tables", "email")], "emial")).toEqual(["email"]);
    expect(labels([item("history", "select users", { fuzzy: false })], "usre")).toEqual([]);
  });

  it("allows no typos for two letters and two typos from six letters", () => {
    expect(labels([item("tables", "ux")], "uy")).toEqual([]);
    expect(labels([item("tables", "customers")], "cutsomres")).toEqual(["customers"]);
  });

  it("matches initials instead of scattered letters", () => {
    expect(labels([item("tables", "order_items")], "oi")).toEqual(["order_items"]);
    expect(labels([item("tables", "orderItems")], "oi")).toEqual(["orderItems"]);
    expect(labels([item("tables", "audit_users")], "sfu")).toEqual([]);
    expect(labels([item("history", "order_items", { fuzzy: false })], "oi")).toEqual([]);
  });

  it("keeps exact > prefix > word prefix > substring > typo ordering", () => {
    const items = ["superuser", "audit_users", "user_roles", "usre_x", "users", "user"].map((l) => item("tables", l));
    expect(labels(items, "user")).toEqual(["user", "users", "user_roles", "audit_users", "superuser", "usre_x"]);
    expect(scoreText("user", "superuser")!).toBeGreaterThan(scoreText("usre", "users")!);
  });
});

/** Deterministic PRNG so the property test is reproducible. */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

describe("incremental ranking equals a full scan", () => {
  const vocabulary = ["users", "user_roles", "orders", "orderItems", "đơn_hàng", "café", "email", "customer", "id", "created_at", "ΟΣΑ"];
  const categories: Searchable["category"][] = ["tables", "columns", "tabs", "history", "commands"];
  const random = prng(42);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  const items = Array.from({ length: 400 }, (_, i) => {
    const category = pick(categories);
    const label = [pick(vocabulary), random() < 0.5 ? pick(vocabulary) : ""].filter(Boolean).join(random() < 0.5 ? "." : "_");
    return item(category, label, { keywords: random() < 0.3 ? pick(vocabulary) : undefined, description: `conn${i % 3} › public`, fuzzy: category !== "history" });
  });
  const typed = ["user email", "usre_roels", "ord%id", "don hang", "cafe id", "custmer", "oi", "/t users", "ΟΣΑ", "e", "created*at x"];

  it("matches rankResults on every keystroke, backspace and category switch", () => {
    const rank = createPaletteRanker<Searchable>();
    let checked = 0;
    for (const phrase of typed) {
      const steps = [...Array.from({ length: phrase.length }, (_, k) => phrase.slice(0, k + 1)), phrase.slice(0, -2), phrase.slice(0, 1), ""];
      for (const raw of steps) {
        for (const category of ["all", "tables", "columns"] as const) {
          const query = parseQuery(raw);
          expect(rank(items, query, category), `${raw} in ${category}`).toEqual(rankResults(items, query, category));
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it("rescans only the previous matches when the query just gets longer", () => {
    let reads = 0;
    const skipped = item("tables", "logs");
    Object.defineProperty(skipped, "category", { get: () => { reads++; return "tables"; } });
    const list = [item("tables", "users"), skipped];
    const rank = createPaletteRanker<Searchable>();
    rank(list, parseQuery("user"), "all");
    const afterFirst = reads;
    rank(list, parseQuery("users"), "all");
    expect(reads).toBe(afterFirst);
  });

  it("answers backspace from the recent-search history without rescanning", () => {
    let reads = 0;
    const users = item("tables", "users");
    Object.defineProperty(users, "category", { get: () => { reads++; return "tables"; } });
    const rank = createPaletteRanker<Searchable>();
    const list = [users];
    const first = rank(list, parseQuery("us"), "all");
    rank(list, parseQuery("use"), "all");
    const beforeBackspace = reads;
    expect(rank(list, parseQuery("us"), "all")).toBe(first);
    expect(reads).toBe(beforeBackspace);
  });
});
