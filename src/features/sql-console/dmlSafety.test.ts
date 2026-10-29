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
  ])("warns for %s", (sql, expected) => expect(unsafeSqlDml(sql)).toBe(expected));

  it.each([
    "SELECT 'DELETE FROM users; WHERE'",
    "-- UPDATE users SET x=1\n SELECT 1",
    "UPDATE users SET note = 'WHERE' WHERE id = 1",
    "DELETE FROM users WHERE id IN (SELECT id FROM other)",
    "SELECT * FROM users FOR UPDATE",
    "SELECT * FROM users FOR NO KEY UPDATE",
  ])("does not warn for %s", (sql) => expect(unsafeSqlDml(sql)).toBeNull());

  it("does not treat MySQL subtraction as a line comment", () => {
    expect(unsafeSqlDml("SELECT 1--1; DELETE FROM users", true)).toBe("DELETE");
    expect(unsafeSqlDml("SELECT 1; # DELETE FROM users\nSELECT 2", true)).toBeNull();
  });
});

describe("MongoDB DML safety", () => {
  it.each([
    ['db.users.deleteMany({})', "DELETE"],
    ['/* comment */ db.users.updateMany( { }, {"$set":{"x":1}})', "UPDATE"],
    ['db.users.deleteOne()', "DELETE"],
    ['db.users.updateMany({invalid}, {"$set":{"x":1}})', "UPDATE"],
  ])("warns for %s", (query, expected) => expect(unsafeMongoDml(query)).toBe(expected));

  it.each([
    'db.users.deleteMany({"name":"} WHERE"})',
    'db.users.updateOne({"id":1}, {"$set":{"x":1}})',
    'db.users.find({})',
  ])("does not warn for %s", (query) => expect(unsafeMongoDml(query)).toBeNull());
});
