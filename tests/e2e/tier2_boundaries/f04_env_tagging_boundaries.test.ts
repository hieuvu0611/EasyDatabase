import { describe, it } from "../helpers/testHarness";
import { expect } from "../helpers/assertions";
import { getEnvironmentColor } from "../tier1_features/f04_env_tagging.test";

describe("Tier 2 - F4 Boundaries: Environment Tagging", () => {
  it("B4-01: Handles undefined or empty environment tag with safe development fallback", () => {
    const resUndefined = getEnvironmentColor(undefined);
    expect(resUndefined.text).toContain("emerald");

    const resEmpty = getEnvironmentColor("");
    expect(resEmpty.text).toContain("emerald");
  });

  it("B4-02: Handles uppercase and mixed-case environment tags", () => {
    const resProdUpper = getEnvironmentColor("PRODUCTION");
    expect(resProdUpper.text).toContain("red");

    const resStagingMixed = getEnvironmentColor("StAgInG");
    expect(resStagingMixed.text).toContain("amber");

    const resDevUpper = getEnvironmentColor("DEVELOPMENT");
    expect(resDevUpper.text).toContain("emerald");
  });

  it("B4-03: Handles abbreviation prefixes (prod-east, staging-eu, dev-local)", () => {
    const eastProd = getEnvironmentColor("prod-east-1");
    expect(eastProd.text).toContain("red");

    const stagingEu = getEnvironmentColor("staging-v2");
    expect(stagingEu.text).toContain("amber");

    const localDev = getEnvironmentColor("dev-test");
    expect(localDev.text).toContain("emerald");
  });

  it("B4-04: Handles unrecognized custom tag by defaulting to safe development palette", () => {
    const unknownTag = getEnvironmentColor("sandbox-ephemeral-10");
    expect(unknownTag.text).toContain("emerald");
    expect(unknownTag.border).toContain("emerald");
  });

  it("B4-05: Verifies badge styling contract provides distinct CSS background, text, and border classes", () => {
    const prod = getEnvironmentColor("prod");
    expect(prod.bg).toBeDefined();
    expect(prod.text).toBeDefined();
    expect(prod.border).toBeDefined();
    expect(prod.bg).toNotEqual(prod.text);
  });
});
