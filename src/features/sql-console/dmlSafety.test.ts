import { describe, expect, it } from "vitest";
import { unsafeMongoDml, unsafeSqlDml } from "./dmlSafety";

describe("SQL DML safety", () => {
  it.each([
    ["UPDATE users SET active = false", "UPDATE"],
    ["SELECT * FROM x WHERE id = 1; DELETE FROM users", "DELETE"],
    ["UPDATE users SET note = 'WHERE'; SELECT 1", "UPDATE"],
    ["DELETE FROM users /* WHERE id = 1 */", "DELETE"],
    ["UPDATE users SET note = (SELECT note FROM other WHERE id = 1)", "UPDATE"],
    ["WITH x AS (DELETE FROM users RETURNING *) SELECT * FROM x WHERE id = 1", "DELETE"],
    ["UPDATE users SET note = $$WHERE; DELETE$$", "UPDATE"],
    ["DELETE FROM users WHERE id = 1; UPDATE users SET active = false", "UPDATE"],
    ["/*!40101 UPDATE users SET active = 0 */", "UPDATE"],
    ["UPDATE users SET x = 1 /* outer /* nested */ ; WHERE */", "UPDATE"],
    ["WITH x AS (SELECT 1) DELETE FROM users", "DELETE"],
    ["WITH x AS MATERIALIZED (UPDATE users SET x = 1 RETURNING *) SELECT * FROM x", "UPDATE"],
    ["EXPLAIN ANALYZE DELETE FROM users", "DELETE"],
    ["EXPLAIN (ANALYZE, FORMAT JSON) DELETE FROM users", "DELETE"],
    ["EXPLAIN ANALYZE UPDATE users SET active = false", "UPDATE"],
    ["COPY (DELETE FROM users RETURNING *) TO STDOUT", "DELETE"],
    ["PREPARE p AS DELETE FROM users", "DELETE"],
  ])("warns for %s", (sql, expected) => expect(unsafeSqlDml(sql)).toBe(expected));

  it.each([
    "SELECT 'DELETE FROM users; WHERE'",
    "-- UPDATE users SET x=1\n SELECT 1",
    "UPDATE users SET note = 'WHERE' WHERE id = 1",
    "DELETE FROM users WHERE id IN (SELECT id FROM other)",
    "SELECT * FROM users FOR UPDATE",
    "SELECT * FROM users FOR NO KEY UPDATE",
    "INSERT INTO t (id, x) VALUES (1, 2) ON DUPLICATE KEY UPDATE x = 2",
    "INSERT INTO t (id, x) VALUES (1, 2) ON CONFLICT (id) DO UPDATE SET x = EXCLUDED.x",
    "MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET x = s.x",
    "CREATE TRIGGER trg BEFORE UPDATE ON t FOR EACH ROW EXECUTE FUNCTION f()",
    "CREATE TRIGGER trg AFTER INSERT OR DELETE ON t FOR EACH ROW EXECUTE FUNCTION f()",
    "GRANT SELECT, UPDATE, DELETE ON t TO app",
    "WITH c AS (SELECT 1) INSERT INTO t SELECT * FROM c ON CONFLICT (id) DO UPDATE SET x = 1",
    "EXPLAIN ANALYZE SELECT * FROM users FOR UPDATE",
    "EXPLAIN ANALYZE DELETE FROM users WHERE id = 1",
  ])("does not warn for %s", (sql) => expect(unsafeSqlDml(sql)).toBeNull());

  it("does not treat MySQL subtraction as a line comment", () => {
    expect(unsafeSqlDml("SELECT 1--1; DELETE FROM users", true)).toBe("DELETE");
    expect(unsafeSqlDml("SELECT 1; # DELETE FROM users\nSELECT 2", true)).toBeNull();
  });
});

describe("MongoDB DML safety", () => {
  it.each([
    ['db.users.deleteMany({})', "DELETE"],
    ['db.getCollection("audit.logs").deleteMany({})', "DELETE"],
    ['db.getCollection("evil\\").drop()").updateMany({}, {"$set":{"x":1}})', "UPDATE"],
    ['/* comment */ db.users.updateMany( { }, {"$set":{"x":1}})', "UPDATE"],
    ['db.users.deleteOne()', "DELETE"],
    ['db.users.updateMany({invalid}, {"$set":{"x":1}})', "UPDATE"],
  ])("warns for %s", (query, expected) => expect(unsafeMongoDml(query)).toBe(expected));

  it.each([
    'db.users.deleteMany({"name":"} WHERE"})',
    'db.getCollection("audit.logs").deleteOne({"_id":"1"})',
    'db.users.updateOne({"id":1}, {"$set":{"x":1}})',
    'db.users.find({})',
  ])("does not warn for %s", (query) => expect(unsafeMongoDml(query)).toBeNull());
});
