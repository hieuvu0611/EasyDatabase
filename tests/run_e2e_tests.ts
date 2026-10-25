/**
 * Master E2E Test Runner for EasyDatabase UI/UX Refactor
 * Executes 4-tier test suites (Tiers 1-4) and generates structured execution summary.
 * Runnable directly with: bun tests/run_e2e_tests.ts
 */

import * as path from "node:path";
import * as fs from "node:fs";
import { globalHarness } from "./e2e/helpers/testHarness";
import { moduleStatuses } from "./e2e/helpers/contractLoaders";

async function main() {
  console.log("===============================================================================");
  console.log("             EASYDATABASE UI/UX REFACTOR - E2E AUTOMATED TEST SUITE            ");
  console.log("===============================================================================");
  console.log(`Execution Time: ${new Date().toISOString()}`);
  console.log(`Runtime: Bun ${typeof Bun !== "undefined" ? Bun.version : "Node " + process.version}`);
  console.log(`Working Directory: ${process.cwd()}\n`);

  console.log("\x1b[1m--- Progressive Module Status Check ---\x1b[0m");
  for (const [key, status] of Object.entries(moduleStatuses)) {
    const icon = status.isImplemented ? "\x1b[32m[LIVE FILE READY]\x1b[0m" : "\x1b[33m[PROGRESSIVE ORACLE]\x1b[0m";
    console.log(`- ${status.moduleName}: ${icon} (${path.relative(process.cwd(), status.expectedPath)})`);
  }
  console.log("");

  const testDirs = [
    { tier: "Tier 1: Feature Coverage", dir: path.join(__dirname, "e2e/tier1_features") },
    { tier: "Tier 2: Boundary & Corner Cases", dir: path.join(__dirname, "e2e/tier2_boundaries") },
    { tier: "Tier 3: Cross-Feature Combinations", dir: path.join(__dirname, "e2e/tier3_combinations") },
    { tier: "Tier 4: Real-World Scenarios", dir: path.join(__dirname, "e2e/tier4_scenarios") },
  ];

  // Discover and import all test files
  for (const { dir } of testDirs) {
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith(".test.ts") || f.endsWith(".spec.ts")).sort();
      for (const file of files) {
        const fullPath = path.join(dir, file);
        await import(fullPath);
      }
    }
  }

  // Run all registered suites
  const startTime = Date.now();
  const results = await globalHarness.runAll(true);
  const totalDuration = Date.now() - startTime;

  // Breakdown by Tier
  const tierBreakdown: Record<string, { total: number; passed: number; failed: number }> = {
    "Tier 1: Feature Coverage": { total: 0, passed: 0, failed: 0 },
    "Tier 2: Boundary & Corner Cases": { total: 0, passed: 0, failed: 0 },
    "Tier 3: Cross-Feature Combinations": { total: 0, passed: 0, failed: 0 },
    "Tier 4: Real-World Scenarios": { total: 0, passed: 0, failed: 0 },
  };

  for (const suite of results.suites) {
    let tierName = "Tier 1: Feature Coverage";
    if (suite.name.startsWith("Tier 2")) {
      tierName = "Tier 2: Boundary & Corner Cases";
    } else if (suite.name.startsWith("Tier 3")) {
      tierName = "Tier 3: Cross-Feature Combinations";
    } else if (suite.name.startsWith("Tier 4")) {
      tierName = "Tier 4: Real-World Scenarios";
    }

    tierBreakdown[tierName].total += suite.tests.length;
    tierBreakdown[tierName].passed += suite.passedCount;
    tierBreakdown[tierName].failed += suite.failedCount;
  }

  console.log("\n===============================================================================");
  console.log("                             TEST EXECUTION SUMMARY                            ");
  console.log("===============================================================================");

  for (const [tier, counts] of Object.entries(tierBreakdown)) {
    const statusText = counts.failed === 0 ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
    console.log(`  ${tier.padEnd(38)} : ${counts.passed}/${counts.total} passed [${statusText}]`);
  }

  console.log("-------------------------------------------------------------------------------");
  console.log(`  Grand Total Tests Executed             : ${results.total}`);
  console.log(`  Passed                                 : \x1b[32m${results.passed}\x1b[0m`);
  console.log(`  Failed                                 : ${results.failed > 0 ? `\x1b[31m${results.failed}\x1b[0m` : "0"}`);
  console.log(`  Execution Time                         : ${totalDuration}ms`);
  console.log("===============================================================================");

  // Minimum threshold check
  const MIN_REQUIRED_TESTS = 141;
  if (results.total < MIN_REQUIRED_TESTS) {
    console.error(`\x1b[31mERROR: Total tests (${results.total}) fell below minimum required (${MIN_REQUIRED_TESTS})!\x1b[0m`);
    process.exit(1);
  }

  if (results.failed > 0) {
    console.error(`\x1b[31mFAILURE: ${results.failed} tests failed!\x1b[0m`);
    process.exit(1);
  }

  console.log(`\x1b[32mSUCCESS: All ${results.total} E2E tests passed cleanly (Exit Code 0).\x1b[0m\n`);
  process.exit(0);
}

main().catch((err) => {
  console.error("Fatal error running test suite:", err);
  process.exit(1);
});
