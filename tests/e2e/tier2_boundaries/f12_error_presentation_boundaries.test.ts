import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getDbErrorParser } from "../helpers/contractLoaders";

describe("Tier 2 - F12 Boundaries: Database Error Presentation", () => {
  it("B12-01: Handles empty or undefined error input gracefully", async () => {
    const parse = await getDbErrorParser();
    const parsed = parse("");

    expect(parsed).toBeDefined();
    expect(parsed.category).toBe("unknown");
    expect(parsed.rawMessage).toBe("");
  });

  it("B12-02: Handles massive multiline stack traces without performance penalty", async () => {
    const parse = await getDbErrorParser();
    const giantTrace = "Error: connect ECONNREFUSED 127.0.0.1:5432\n" + "    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1494:16)\n".repeat(100);

    const start = Date.now();
    const parsed = parse(giantTrace, "postgres");
    const duration = Date.now() - start;

    expect(parsed.category).toBe("network");
    expect(duration).toBeLessThan(50);
  });

  it("B12-03: Handles MySQL numeric error codes (e.g. Error 1045 ER_ACCESS_DENIED_ERROR)", async () => {
    const parse = await getDbErrorParser();
    const raw = "Error 1045 (28000): Access denied for user 'root'@'localhost' (using password: YES)";
    const parsed = parse(raw, "mysql");

    expect(parsed.category).toBe("auth");
    expect(parsed.userMessageFallback).toMatch(/authentication/i);
  });

  it("B12-04: Handles PostgreSQL SQLSTATE code 23505 (unique_violation)", async () => {
    const parse = await getDbErrorParser();
    const raw = 'db error: ERROR: duplicate key value violates unique constraint "users_pkey" (SQLSTATE 23505)';
    const parsed = parse(raw, "postgres");

    expect(parsed.category).toBe("constraint");
  });

  it("B12-05: Verifies ParsedDbError contract conforms strictly to PROJECT.md interface contract", async () => {
    const parse = await getDbErrorParser();
    const parsed = parse("syntax error at or near 'SELECT'");

    expect(parsed).toBeDefined();
    expect(["auth", "network", "syntax", "constraint", "timeout", "unknown"]).toContain(parsed.category);
    expect(typeof parsed.rawMessage).toBe("string");
    expect(typeof parsed.userMessageKey).toBe("string");
    expect(typeof parsed.userMessageFallback).toBe("string");
    expect(typeof parsed.actionableHintKey).toBe("string");
    expect(typeof parsed.actionableHintFallback).toBe("string");
  });
});
