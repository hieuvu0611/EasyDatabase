import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getUriParser } from "../helpers/contractLoaders";

describe("Tier 1 - F5: Direct URI Connection String Parsing", () => {
  it("F5-01: Verifies parsing standard PostgreSQL URI with credentials and custom port", async () => {
    const parse = await getUriParser();
    const uri = "postgres://pguser:secretpass@db.example.com:5433/production_db";
    const result = parse(uri);

    expect(result).toBeDefined();
    expect(result?.db_type).toBe("postgres");
    expect(result?.host).toBe("db.example.com");
    expect(result?.port).toBe(5433);
    expect(result?.database).toBe("production_db");
    expect(result?.username).toBe("pguser");
    expect(result?.password).toBe("secretpass");
  });

  it("F5-02: Verifies parsing postgresql:// URI without explicit port resolves default port 5432", async () => {
    const parse = await getUriParser();
    const uri = "postgresql://localhost/mydb";
    const result = parse(uri);

    expect(result).toBeDefined();
    expect(result?.db_type).toBe("postgres");
    expect(result?.host).toBe("localhost");
    expect(result?.port).toBe(5432);
    expect(result?.database).toBe("mydb");
  });

  it("F5-03: Verifies parsing MySQL URI with query options and port 3306", async () => {
    const parse = await getUriParser();
    const uri = "mysql://root:toor@127.0.0.1:3306/app_store?charset=utf8mb4";
    const result = parse(uri);

    expect(result).toBeDefined();
    expect(result?.db_type).toBe("mysql");
    expect(result?.host).toBe("127.0.0.1");
    expect(result?.port).toBe(3306);
    expect(result?.database).toBe("app_store");
    expect(result?.username).toBe("root");
    expect(result?.password).toBe("toor");
    expect(result?.options?.charset).toBe("utf8mb4");
  });

  it("F5-04: Verifies parsing MongoDB URI with replica set options", async () => {
    const parse = await getUriParser();
    const uri = "mongodb://mongoAdmin:clusterKey@mongo-cluster.local:27017/analytics_db?authSource=admin&replicaSet=rs0";
    const result = parse(uri);

    expect(result).toBeDefined();
    expect(result?.db_type).toBe("mongodb");
    expect(result?.host).toBe("mongo-cluster.local");
    expect(result?.port).toBe(27017);
    expect(result?.database).toBe("analytics_db");
    expect(result?.username).toBe("mongoAdmin");
    expect(result?.password).toBe("clusterKey");
    expect(result?.options?.authSource).toBe("admin");
    expect(result?.options?.replicaSet).toBe("rs0");
  });

  it("F5-05: Verifies parsing Redis URI with database index", async () => {
    const parse = await getUriParser();
    const uri = "redis://:secretRedisToken@cache.local:6379/3";
    const result = parse(uri);

    expect(result).toBeDefined();
    expect(result?.db_type).toBe("redis");
    expect(result?.host).toBe("cache.local");
    expect(result?.port).toBe(6379);
    expect(result?.database).toBe("3");
    expect(result?.password).toBe("secretRedisToken");
  });

  it("F5-06: Verifies non-database or unsupported scheme returns null", async () => {
    const parse = await getUriParser();
    expect(parse("http://example.com:8080/data")).toBeNull();
    expect(parse("ftp://user:pass@host/file")).toBeNull();
    expect(parse("not_a_valid_uri")).toBeNull();
  });
});
