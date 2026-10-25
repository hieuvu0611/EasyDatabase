import { describe, it, expect } from "vitest";
import { needsCatalogLoad, CATALOG_TTL_MS, type CatalogSnapshot } from "./catalogStore";

const snap = (status: CatalogSnapshot["status"], fetchedAt: number): CatalogSnapshot => ({ status, entries: [], error: null, fetchedAt });

describe("needsCatalogLoad", () => {
  it("loads when missing, failed or stale", () => {
    expect(needsCatalogLoad(undefined, 0)).toBe(true);
    expect(needsCatalogLoad(snap("error", 1000), 1000)).toBe(true);
    expect(needsCatalogLoad(snap("ready", 0), CATALOG_TTL_MS + 1)).toBe(true);
  });
  it("skips while loading or fresh", () => {
    expect(needsCatalogLoad(snap("loading", 0), CATALOG_TTL_MS * 10)).toBe(false);
    expect(needsCatalogLoad(snap("ready", 1000), 1000 + CATALOG_TTL_MS)).toBe(false);
  });
});
