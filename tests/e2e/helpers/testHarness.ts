/**
 * E2E Test Suite - Test Runner & Harness
 * Provides describe/it execution, async handling, and structured summary reporting
 */

export interface TestResult {
  suite: string;
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  error?: Error;
}

export interface TestSuiteResult {
  name: string;
  tests: TestResult[];
  passedCount: number;
  failedCount: number;
  durationMs: number;
}

type TestFn = () => void | Promise<void>;
type HookFn = () => void | Promise<void>;

interface TestCase {
  name: string;
  fn: TestFn;
}

interface SuiteDef {
  name: string;
  tests: TestCase[];
  beforeEachHooks: HookFn[];
  afterEachHooks: HookFn[];
}

class Harness {
  private suites: SuiteDef[] = [];
  private currentSuite: SuiteDef | null = null;
  private results: TestSuiteResult[] = [];

  describe(name: string, fn: () => void): void {
    const suite: SuiteDef = {
      name,
      tests: [],
      beforeEachHooks: [],
      afterEachHooks: [],
    };
    const prev = this.currentSuite;
    this.currentSuite = suite;
    this.suites.push(suite);
    try {
      fn();
    } finally {
      this.currentSuite = prev;
    }
  }

  it(name: string, fn: TestFn): void {
    if (!this.currentSuite) {
      this.describe("Default Suite", () => {
        this.it(name, fn);
      });
      return;
    }
    this.currentSuite.tests.push({ name, fn });
  }

  beforeEach(fn: HookFn): void {
    if (this.currentSuite) {
      this.currentSuite.beforeEachHooks.push(fn);
    }
  }

  afterEach(fn: HookFn): void {
    if (this.currentSuite) {
      this.currentSuite.afterEachHooks.push(fn);
    }
  }

  async runAll(verbose = true): Promise<{ total: number; passed: number; failed: number; suites: TestSuiteResult[] }> {
    this.results = [];
    let grandTotal = 0;
    let grandPassed = 0;
    let grandFailed = 0;

    for (const suite of this.suites) {
      const suiteStart = Date.now();
      const suiteResult: TestSuiteResult = {
        name: suite.name,
        tests: [],
        passedCount: 0,
        failedCount: 0,
        durationMs: 0,
      };

      if (verbose) {
        console.log(`\n\x1b[1m\x1b[34m[SUITE]\x1b[0m \x1b[1m${suite.name}\x1b[0m`);
      }

      for (const test of suite.tests) {
        grandTotal++;
        const testStart = Date.now();
        let status: "passed" | "failed" = "passed";
        let testErr: Error | undefined;

        try {
          // run beforeEach
          for (const hook of suite.beforeEachHooks) {
            await hook();
          }
          // run test
          await test.fn();
          // run afterEach
          for (const hook of suite.afterEachHooks) {
            await hook();
          }
        } catch (err: any) {
          status = "failed";
          testErr = err instanceof Error ? err : new Error(String(err));
        }

        const durationMs = Date.now() - testStart;
        const testResult: TestResult = {
          suite: suite.name,
          name: test.name,
          status,
          durationMs,
          error: testErr,
        };

        suiteResult.tests.push(testResult);

        if (status === "passed") {
          suiteResult.passedCount++;
          grandPassed++;
          if (verbose) {
            console.log(`  \x1b[32m✓\x1b[0m ${test.name} \x1b[2m(${durationMs}ms)\x1b[0m`);
          }
        } else {
          suiteResult.failedCount++;
          grandFailed++;
          if (verbose) {
            console.log(`  \x1b[31m✗\x1b[0m ${test.name} \x1b[2m(${durationMs}ms)\x1b[0m`);
            console.log(`    \x1b[31m${testErr?.message}\x1b[0m`);
            if (testErr?.stack) {
              const relevantLines = testErr.stack
                .split("\n")
                .slice(1, 4)
                .map((l) => `      \x1b[2m${l.trim()}\x1b[0m`)
                .join("\n");
              console.log(relevantLines);
            }
          }
        }
      }

      suiteResult.durationMs = Date.now() - suiteStart;
      this.results.push(suiteResult);
    }

    return {
      total: grandTotal,
      passed: grandPassed,
      failed: grandFailed,
      suites: this.results,
    };
  }

  clear(): void {
    this.suites = [];
    this.currentSuite = null;
    this.results = [];
  }
}

export const globalHarness = new Harness();

export const describe = (name: string, fn: () => void) => globalHarness.describe(name, fn);
export const it = (name: string, fn: TestFn) => globalHarness.it(name, fn);
export const test = it;
export const beforeEach = (fn: HookFn) => globalHarness.beforeEach(fn);
export const afterEach = (fn: HookFn) => globalHarness.afterEach(fn);
