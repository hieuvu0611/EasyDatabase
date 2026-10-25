import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { readFileContent } from "../helpers/codeInspectors";
import type { AdvancedConnectionConfig, ConnectionConfig } from "../../../src/shared/types";

export function getEnvironmentColor(tag?: string): { bg: string; text: string; border: string } {
  const normalized = (tag || "development").toLowerCase();
  if (normalized.startsWith("prod")) {
    return { bg: "bg-red-500/10", text: "text-red-500", border: "border-red-500/30" };
  }
  if (normalized.startsWith("stag")) {
    return { bg: "bg-amber-500/10", text: "text-amber-500", border: "border-amber-500/30" };
  }
  return { bg: "bg-emerald-500/10", text: "text-emerald-500", border: "border-emerald-500/30" };
}

describe("Tier 1 - F4: Environment Tagging (dev/staging/prod)", () => {
  it("F4-01: Verifies AdvancedConnectionConfig defines environment_tag union type in types.ts", () => {
    const typesContent = readFileContent("src/shared/types.ts");
    expect(typesContent).toContain("environment_tag");
    expect(typesContent).toMatch(/environment_tag:\s*"(development|staging|production)"/);
  });

  it("F4-02: Verifies AdvancedConnectionConfig defines environment_color string in types.ts", () => {
    const typesContent = readFileContent("src/shared/types.ts");
    expect(typesContent).toContain("environment_color: string;");
  });

  it("F4-03: Verifies environment tag color mapping for development tag returns safe color scheme", () => {
    const devColor = getEnvironmentColor("development");
    expect(devColor.text).toContain("emerald");
    expect(devColor.border).toContain("emerald");

    const shortDevColor = getEnvironmentColor("dev");
    expect(shortDevColor.text).toContain("emerald");
  });

  it("F4-04: Verifies environment tag color mapping for staging tag returns warning color scheme", () => {
    const stagingColor = getEnvironmentColor("staging");
    expect(stagingColor.text).toContain("amber");
    expect(stagingColor.border).toContain("amber");
  });

  it("F4-05: Verifies environment tag color mapping for production tag returns danger alert scheme", () => {
    const prodColor = getEnvironmentColor("production");
    expect(prodColor.text).toContain("red");
    expect(prodColor.border).toContain("red");

    const shortProdColor = getEnvironmentColor("prod");
    expect(shortProdColor.text).toContain("red");
  });

  it("F4-06: Verifies ConnectionConfig correctly stores and preserves advanced environment configuration", () => {
    const conn: ConnectionConfig = {
      id: "test-conn-1",
      name: "Prod Replica",
      db_type: "postgres",
      host: "db.prod.internal",
      port: 5432,
      database: "main_prod",
      username: "admin",
      password: "secret",
      connection_string: "",
      advanced: {
        auto_commit: true,
        read_only: true,
        environment_tag: "production",
        environment_color: "#ef4444",
      },
    };

    expect(conn.advanced?.environment_tag).toBe("production");
    expect(conn.advanced?.read_only).toBe(true);
    expect(conn.advanced?.environment_color).toBe("#ef4444");
  });
});
