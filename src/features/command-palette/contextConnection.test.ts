import { describe, it, expect } from "vitest";
import { resolveContextConnId } from "./contextConnection";

describe("resolveContextConnId", () => {
  it("prefers the active tab's connection", () => {
    expect(resolveContextConnId({ activeObjectConnId: "b", activeConnectionId: "a", activeConnIds: ["a", "b"] })).toBe("b");
  });
  it("falls back to activeConnectionId, then the first active connection", () => {
    expect(resolveContextConnId({ activeObjectConnId: null, activeConnectionId: "b", activeConnIds: ["a", "b"] })).toBe("b");
    expect(resolveContextConnId({ activeObjectConnId: "gone", activeConnectionId: null, activeConnIds: ["a"] })).toBe("a");
  });
  it("returns null when nothing is connected", () => {
    expect(resolveContextConnId({ activeObjectConnId: "x", activeConnectionId: "y", activeConnIds: [] })).toBeNull();
  });
});
