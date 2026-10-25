import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getDbErrorParser } from "../helpers/contractLoaders";

describe("Tier 1 - F12: Database Error Classification & Guidance", () => {
  it("F12-01: Verifies classification of database authentication failures", async () => {
    const parse = await getDbErrorParser();
    const raw = 'error: password authentication failed for user "postgres"';
    const parsed = parse(raw, "postgres");

    expect(parsed.category).toBe("auth");
    expect(parsed.rawMessage).toBe(raw);
    expect(parsed.userMessageFallback).toMatch(/authentication/i);
    expect(parsed.actionableHintFallback).toMatch(/username|password|credentials/i);
  });

  it("F12-02: Verifies classification of network connection refusal", async () => {
    const parse = await getDbErrorParser();
    const raw = "connect ECONNREFUSED 127.0.0.1:5432";
    const parsed = parse(raw, "postgres");

    expect(parsed.category).toBe("network");
    expect(parsed.userMessageFallback).toMatch(/connect/i);
    expect(parsed.actionableHintFallback).toMatch(/host|port|network/i);
  });

  it("F12-03: Verifies classification of SQL syntax errors", async () => {
    const parse = await getDbErrorParser();
    const raw = 'ERROR: syntax error at or near "SELCT" at character 1';
    const parsed = parse(raw, "postgres");

    expect(parsed.category).toBe("syntax");
    expect(parsed.userMessageFallback).toMatch(/syntax/i);
    expect(parsed.actionableHintFallback).toMatch(/syntax|query/i);
  });

  it("F12-04: Verifies classification of constraint violation errors", async () => {
    const parse = await getDbErrorParser();
    const raw = 'ERROR: duplicate key value violates unique constraint "users_email_key"';
    const parsed = parse(raw, "postgres");

    expect(parsed.category).toBe("constraint");
    expect(parsed.userMessageFallback).toMatch(/constraint/i);
    expect(parsed.actionableHintFallback).toMatch(/duplicate|constraint/i);
  });

  it("F12-05: Verifies classification of query execution timeouts", async () => {
    const parse = await getDbErrorParser();
    const raw = "canceling statement due to statement timeout";
    const parsed = parse(raw, "postgres");

    expect(parsed.category).toBe("timeout");
    expect(parsed.userMessageFallback).toMatch(/timed out|timeout/i);
    expect(parsed.actionableHintFallback).toMatch(/timeout|query/i);
  });

  it("F12-06: Verifies unclassified errors fall back to 'unknown' category with technical detail intact", async () => {
    const parse = await getDbErrorParser();
    const raw = "An unexplained internal disk I/O error occurred in engine storage engine";
    const parsed = parse(raw, "mysql");

    expect(parsed.category).toBe("unknown");
    expect(parsed.rawMessage).toBe(raw);
    expect(parsed.userMessageFallback.length).toBeGreaterThan(0);
    expect(parsed.actionableHintFallback?.length).toBeGreaterThan(0);
  });
});
