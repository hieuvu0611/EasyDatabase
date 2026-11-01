import { describe, it, expect } from "vitest";
import {
  createEgressPolicy,
  filterAllowedTables,
  findBlockedReference,
  isTableAllowed,
  redactBlockedReferences,
} from "./egressPolicy";

const policy = createEgressPolicy(["Secret_Tokens", "audit.payments", "khách_hàng", "my-table"]);

describe("egress policy", () => {
  it("blocks tables case-insensitively, including schema-qualified, Unicode, and hyphenated names", () => {
    expect(isTableAllowed(policy, "secret_tokens")).toBe(false);
    expect(isTableAllowed(policy, "public.SECRET_TOKENS")).toBe(false);
    expect(isTableAllowed(policy, "payments")).toBe(false);
    expect(isTableAllowed(policy, "KHÁCH_HÀNG")).toBe(false);
    expect(isTableAllowed(policy, 'public."my-table"')).toBe(false);
    expect(isTableAllowed(policy, "users")).toBe(true);
  });

  it("filters blocked tables out of a list", () => {
    const names = filterAllowedTables(policy, [{ name: "users" }, { name: "secret_tokens" }], (t) => t.name);
    expect(names).toEqual([{ name: "users" }]);
  });

  it("detects blocked tables referenced in SQL and MQL text, including Unicode and quoted/hyphenated names", () => {
    expect(findBlockedReference(policy, 'SELECT * FROM "public"."secret_tokens" LIMIT 1')).toBe("secret_tokens");
    expect(findBlockedReference(policy, "db.payments.find({})")).toBe("payments");
    expect(findBlockedReference(policy, "SELECT * FROM khách_hàng")).toBe("khách_hàng");
    expect(findBlockedReference(policy, 'SELECT * FROM "my-table"')).toBe("my-table");
    expect(findBlockedReference(policy, "SELECT * FROM `my-table`")).toBe("my-table");
    expect(findBlockedReference(policy, "SELECT 1 FROM users")).toBeNull();
  });

  it("redacts blocked table names including Unicode and hyphenated names", () => {
    expect(redactBlockedReferences(policy, 'Relation "my-table" and khách_hàng failed')).toBe(
      'Relation "[hidden table]" and [hidden table] failed'
    );
  });

  it("allows everything when nothing is blocked", () => {
    const open = createEgressPolicy([]);
    expect(findBlockedReference(open, "SELECT * FROM secret_tokens")).toBeNull();
    expect(isTableAllowed(open, "secret_tokens")).toBe(true);
  });
});
