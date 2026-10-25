import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getUriParser } from "../helpers/contractLoaders";

describe("Tier 2 - F5 Boundaries: Direct URI Parsing", () => {
  it("B5-01: Handles empty, whitespace-only, or non-string URI inputs returning null", async () => {
    const parse = await getUriParser();
    expect(parse("")).toBeNull();
    expect(parse("    ")).toBeNull();
    expect(parse(null as any)).toBeNull();
    expect(parse(undefined as any)).toBeNull();
  });

  it("B5-02: Handles URL-encoded passwords with special characters (@, :, /, ?, #, &)", async () => {
    const parse = await getUriParser();
    // user: 'myuser', pass: 'p@$$:w/o?r#d&1' -> url encoded
    const encodedPass = encodeURIComponent("p@$$:w/o?r#d&1");
    const uri = `postgres://myuser:${encodedPass}@postgres.prod.net:5432/securedb`;

    const result = parse(uri);
    expect(result).toBeDefined();
    expect(result?.username).toBe("myuser");
    expect(result?.password).toBe("p@$$:w/o?r#d&1");
  });

  it("B5-03: Handles IPv6 host addresses in connection URI", async () => {
    const parse = await getUriParser();
    const uri = "postgres://admin:secret@[::1]:5432/testdb";
    const result = parse(uri);

    expect(result).toBeDefined();
    expect(result?.host).toBe("[::1]");
    expect(result?.port).toBe(5432);
    expect(result?.database).toBe("testdb");
  });

  it("B5-04: Handles out-of-range port numbers (port 0, 70000, -1) by rejecting as null", async () => {
    const parse = await getUriParser();
    expect(parse("postgres://user:pass@host:70000/db")).toBeNull();
    expect(parse("mysql://user:pass@host:0/db")).toBeNull();
    expect(parse("redis://host:-5/0")).toBeNull();
  });

  it("B5-05: Handles URIs without explicit database or trailing slash", async () => {
    const parse = await getUriParser();
    const uri = "mysql://admin:pass@db.local:3306";
    const result = parse(uri);

    expect(result).toBeDefined();
    expect(result?.host).toBe("db.local");
    expect(result?.port).toBe(3306);
    expect(result?.database).toBeUndefined();
  });

  it("B5-06: Handles query strings with complex multi-value parameters", async () => {
    const parse = await getUriParser();
    const uri = "postgres://user:pass@localhost:5432/db?sslmode=require&application_name=EasyDatabase&connect_timeout=10";
    const result = parse(uri);

    expect(result).toBeDefined();
    expect(result?.options?.sslmode).toBe("require");
    expect(result?.options?.application_name).toBe("EasyDatabase");
    expect(result?.options?.connect_timeout).toBe("10");
  });
});
