import { describe, it, expect } from "vitest";
import {
  createEgressPolicy,
  filterAllowedTables,
  findBlockedReference,
  isTableAllowed,
} from "./egressPolicy";

const policy = createEgressPolicy(["Secret_Tokens", "audit.payments"]);

describe("egress policy", () => {
  it("blocks tables case-insensitively, including schema-qualified names", () => {
    expect(isTableAllowed(policy, "secret_tokens")).toBe(false);
    expect(isTableAllowed(policy, "public.SECRET_TOKENS")).toBe(false);
    expect(isTableAllowed(policy, "payments")).toBe(false);
    expect(isTableAllowed(policy, "users")).toBe(true);
  });

  it("filters blocked tables out of a list", () => {
    const names = filterAllowedTables(policy, [{ name: "users" }, { name: "secret_tokens" }], (t) => t.name);
    expect(names).toEqual([{ name: "users" }]);
  });

  it("detects blocked tables referenced in SQL and MQL text", () => {
    expect(findBlockedReference(policy, 'SELECT * FROM "public"."secret_tokens" LIMIT 1')).toBe("secret_tokens");
    expect(findBlockedReference(policy, "db.payments.find({})")).toBe("payments");
    expect(findBlockedReference(policy, "SELECT 1 FROM users")).toBeNull();
  });

  it("allows everything when nothing is blocked", () => {
    const open = createEgressPolicy([]);
    expect(findBlockedReference(open, "SELECT * FROM secret_tokens")).toBeNull();
    expect(isTableAllowed(open, "secret_tokens")).toBe(true);
  });
});
