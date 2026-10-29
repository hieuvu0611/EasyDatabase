import { describe, it, expect } from "vitest";
import {
  quoteIdent,
  qualifyTable,
  shouldQuotePostgres,
  formatColumnForSql,
  sanitizeFilter,
  normalizeQuotes,
  extractFilterAndSort,
  formatCellFilterValue,
  buildCellFilter,
  getFilterSuggestions,
  getOrderBySuggestions,
} from "./filterUtils";

describe("filterUtils", () => {
  describe("qualifyTable", () => {
    it("schema-qualifies Postgres tables when namespace is provided, including dotted schema names", () => {
      expect(qualifyTable("users", "postgres", "sales")).toBe('"sales"."users"');
      expect(qualifyTable("events.v2", "postgres", "schema.with.dot")).toBe(
        '"schema.with.dot"."events.v2"'
      );
      expect(qualifyTable("users", "postgres", "")).toBe('"users"');
      expect(qualifyTable("users", "mysql", "sales")).toBe("`users`");
    });
  });

  describe("quoteIdent", () => {
    it("quotes identifiers for Postgres with double quotes", () => {
      expect(quoteIdent("users", "postgres")).toBe('"users"');
      expect(quoteIdent("user_account", "postgres")).toBe('"user_account"');
      expect(quoteIdent('my"col', "postgres")).toBe('"my""col"');
    });

    it("quotes identifiers for MySQL with backticks", () => {
      expect(quoteIdent("users", "mysql")).toBe("`users`");
      expect(quoteIdent("user`col", "mysql")).toBe("`user``col`");
    });
  });

  describe("shouldQuotePostgres", () => {
    it("returns false for simple lowercase identifiers", () => {
      expect(shouldQuotePostgres("id")).toBe(false);
      expect(shouldQuotePostgres("user_id")).toBe(false);
      expect(shouldQuotePostgres("created_at_2")).toBe(false);
    });

    it("returns true for camelCase or uppercase identifiers", () => {
      expect(shouldQuotePostgres("userId")).toBe(true);
      expect(shouldQuotePostgres("CreatedAt")).toBe(true);
      expect(shouldQuotePostgres("ID")).toBe(true);
    });

    it("returns true for special characters", () => {
      expect(shouldQuotePostgres("user-id")).toBe(true);
      expect(shouldQuotePostgres("user name")).toBe(true);
      expect(shouldQuotePostgres("123abc")).toBe(true);
    });
  });

  describe("formatColumnForSql", () => {
    it("quotes camelCase columns for Postgres", () => {
      expect(formatColumnForSql("userId", "postgres")).toBe('"userId"');
      expect(formatColumnForSql("created_at", "postgres")).toBe("created_at");
    });

    it("quotes all columns for MySQL", () => {
      expect(formatColumnForSql("user_id", "mysql")).toBe("`user_id`");
    });
  });

  describe("sanitizeFilter", () => {
    it("trims whitespace", () => {
      expect(sanitizeFilter("  status = 'active'  ")).toBe("status = 'active'");
    });

    it("strips leading WHERE / where prefix", () => {
      expect(sanitizeFilter("WHERE status = 'active'")).toBe("status = 'active'");
      expect(sanitizeFilter("where id > 10")).toBe("id > 10");
      expect(sanitizeFilter("Where age >= 18")).toBe("age >= 18");
    });

    it("does not strip WHERE inside string literals or identifiers", () => {
      expect(sanitizeFilter("column_where = 5")).toBe("column_where = 5");
    });

    it("normalizes curly quotes automatically", () => {
      expect(sanitizeFilter("status = ‘active’")).toBe("status = 'active'");
      expect(sanitizeFilter("name = “Alice”")).toBe('name = "Alice"');
    });
  });

  describe("normalizeQuotes", () => {
    it("converts curly single quotes to straight single quotes", () => {
      expect(normalizeQuotes("status = ‘active’")).toBe("status = 'active'");
      expect(normalizeQuotes("email = ‚test’")).toBe("email = 'test'");
    });

    it("converts curly double quotes to straight double quotes", () => {
      expect(normalizeQuotes("“column” = 1")).toBe('"column" = 1');
      expect(normalizeQuotes("„col” = 2")).toBe('"col" = 2');
    });

    it("leaves straight quotes unchanged", () => {
      expect(normalizeQuotes("status = 'active' AND \"id\" = 1")).toBe("status = 'active' AND \"id\" = 1");
    });
  });

  describe("extractFilterAndSort", () => {
    it("separates ORDER BY from filter condition", () => {
      const res = extractFilterAndSort("status = 'active' ORDER BY created_at DESC");
      expect(res.filter).toBe("status = 'active'");
      expect(res.orderBy).toBe("created_at DESC");
    });

    it("handles case-insensitive order by with multiple columns", () => {
      const res = extractFilterAndSort("WHERE age > 18 order by name ASC, id DESC");
      expect(res.filter).toBe("age > 18");
      expect(res.orderBy).toBe("name ASC, id DESC");
    });

    it("returns null orderBy when no ORDER BY is specified", () => {
      const res = extractFilterAndSort("status = 'active'");
      expect(res.filter).toBe("status = 'active'");
      expect(res.orderBy).toBeNull();
    });
  });

  describe("formatCellFilterValue", () => {
    it("handles null and undefined", () => {
      expect(formatCellFilterValue(null)).toBe("NULL");
      expect(formatCellFilterValue(undefined)).toBe("NULL");
    });

    it("handles numbers and booleans", () => {
      expect(formatCellFilterValue(42)).toBe("42");
      expect(formatCellFilterValue(3.14)).toBe("3.14");
      expect(formatCellFilterValue(true)).toBe("true");
      expect(formatCellFilterValue(false)).toBe("false");
    });

    it("escapes single quotes in strings", () => {
      expect(formatCellFilterValue("admin")).toBe("'admin'");
      expect(formatCellFilterValue("O'Connor")).toBe("'O''Connor'");
    });
  });

  describe("buildCellFilter", () => {
    it("builds replace filter for value", () => {
      expect(buildCellFilter("status", "active", "replace", "", "postgres")).toBe(`"status" = 'active'`);
      expect(buildCellFilter("status", null, "replace", "", "postgres")).toBe(`"status" IS NULL`);
    });

    it("appends to existing filter with AND", () => {
      const current = `"id" > 10`;
      const result = buildCellFilter("status", "active", "and", current, "postgres");
      expect(result).toBe(`("id" > 10) AND "status" = 'active'`);
    });

    it("builds exclude filter with != or IS NOT NULL", () => {
      expect(buildCellFilter("role", "admin", "exclude", "", "postgres")).toBe(`"role" != 'admin'`);
      expect(buildCellFilter("role", null, "exclude", "", "postgres")).toBe(`"role" IS NOT NULL`);
      expect(buildCellFilter("role", "admin", "exclude", `"id" > 5`, "postgres")).toBe(
        `("id" > 5) AND "role" != 'admin'`
      );
    });
  });

  describe("getFilterSuggestions", () => {
    const columns = [
      { name: "id", data_type: "int4" },
      { name: "userName", data_type: "varchar" },
      { name: "email", data_type: "text" },
      { name: "created_at", data_type: "timestamp" },
    ];

    it("suggests matching columns by prefix", () => {
      const suggestions = getFilterSuggestions("user", 4, columns, "postgres");
      const columnSuggestions = suggestions.filter((s) => s.type === "column");
      expect(columnSuggestions.some((s) => s.label === "userName")).toBe(true);
    });

    it("quotes camelCase column suggestion insertText", () => {
      const suggestions = getFilterSuggestions("user", 4, columns, "postgres");
      const match = suggestions.find((s) => s.label === "userName");
      expect(match?.insertText).toBe('"userName"');
    });

    it("suggests operators when typing", () => {
      const suggestions = getFilterSuggestions("id ", 3, columns, "postgres");
      const operators = suggestions.filter((s) => s.type === "operator");
      expect(operators.length).toBeGreaterThan(0);
      expect(operators.some((o) => o.label.includes("ILIKE"))).toBe(true);
    });

    it("switches to order suggestions when typing after ORDER BY", () => {
      const suggestions = getFilterSuggestions("id > 10 ORDER BY ", 17, columns, "postgres");
      const cols = suggestions.filter((s) => s.type === "column");
      expect(cols.length).toBeGreaterThan(0);
      expect(cols.some((c) => c.label === "userName")).toBe(true);
    });
  });

  describe("getOrderBySuggestions", () => {
    const columns = [
      { name: "id", data_type: "int4" },
      { name: "userName", data_type: "varchar" },
      { name: "email", data_type: "text" },
      { name: "created_at", data_type: "timestamp" },
    ];

    it("suggests columns for empty text", () => {
      const suggestions = getOrderBySuggestions("", 0, columns, "postgres");
      const cols = suggestions.filter((s) => s.type === "column");
      expect(cols.length).toBe(4);
    });

    it("filters columns by prefix", () => {
      const suggestions = getOrderBySuggestions("creat", 5, columns, "postgres");
      const cols = suggestions.filter((s) => s.type === "column");
      expect(cols.length).toBe(1);
      expect(cols[0].label).toBe("created_at");
    });

    it("suggests ASC and DESC direction keywords after column name", () => {
      const suggestions = getOrderBySuggestions("id ", 3, columns, "postgres");
      const operators = suggestions.filter((s) => s.type === "operator");
      expect(operators.some((o) => o.label === "ASC")).toBe(true);
      expect(operators.some((o) => o.label === "DESC")).toBe(true);
      expect(operators.some((o) => o.label === "NULLS LAST")).toBe(true);
    });

    it("handles multiple comma-separated columns", () => {
      const suggestions = getOrderBySuggestions("created_at DESC, ", 17, columns, "postgres");
      const cols = suggestions.filter((s) => s.type === "column");
      expect(cols.some((c) => c.label === "id")).toBe(true);
    });
  });
});
