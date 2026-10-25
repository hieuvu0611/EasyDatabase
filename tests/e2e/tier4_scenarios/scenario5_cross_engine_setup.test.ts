import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getUriParser } from "../helpers/contractLoaders";

describe("Tier 4 - Scenario 5: Cross-Engine Connection Setup via Direct URI Strings", () => {
  it("Executes workflow: parse and configure 4 database engines (Postgres, MySQL, Mongo, Redis)", async () => {
    const parse = await getUriParser();

    // Engine 1: PostgreSQL
    const pg = parse("postgresql://app_user:pass123@postgres.db.local:5432/primary_store?sslmode=disable");
    expect(pg?.db_type).toBe("postgres");
    expect(pg?.host).toBe("postgres.db.local");
    expect(pg?.port).toBe(5432);
    expect(pg?.database).toBe("primary_store");

    // Engine 2: MySQL
    const my = parse("mysql://root:secret@mysql.db.local:3306/inventory");
    expect(my?.db_type).toBe("mysql");
    expect(my?.host).toBe("mysql.db.local");
    expect(my?.port).toBe(3306);
    expect(my?.database).toBe("inventory");

    // Engine 3: MongoDB
    const mg = parse("mongodb://mongo_admin:mongopass@cluster0.mongodb.net:27017/analytics?authSource=admin");
    expect(mg?.db_type).toBe("mongodb");
    expect(mg?.host).toBe("cluster0.mongodb.net");
    expect(mg?.port).toBe(27017);
    expect(mg?.options?.authSource).toBe("admin");

    // Engine 4: Redis
    const rd = parse("redis://:redispass@redis.cache.local:6379/1");
    expect(rd?.db_type).toBe("redis");
    expect(rd?.host).toBe("redis.cache.local");
    expect(rd?.port).toBe(6379);
    expect(rd?.database).toBe("1");
  });
});
