/**
 * E2E Test Suite - Assertions Library
 * Standard assertions for opaque-box E2E testing
 */

export class AssertionError extends Error {
  constructor(message: string, public actual?: any, public expected?: any) {
    super(message);
    this.name = "AssertionError";
  }
}

export function assert(condition: boolean, message = "Assertion failed"): void {
  if (!condition) {
    throw new AssertionError(message);
  }
}

export function assertEquals<T>(actual: T, expected: T, message?: string): void {
  const actualStr = JSON.stringify(actual);
  const expectedStr = JSON.stringify(expected);
  if (actualStr !== expectedStr) {
    throw new AssertionError(
      message || `Expected ${expectedStr} but received ${actualStr}`,
      actual,
      expected
    );
  }
}

export function assertNotEquals<T>(actual: T, expected: T, message?: string): void {
  const actualStr = JSON.stringify(actual);
  const expectedStr = JSON.stringify(expected);
  if (actualStr === expectedStr) {
    throw new AssertionError(
      message || `Expected value NOT to equal ${expectedStr}`,
      actual,
      expected
    );
  }
}

export function assertTrue(actual: any, message = "Expected true"): void {
  if (actual !== true) {
    throw new AssertionError(message, actual, true);
  }
}

export function assertFalse(actual: any, message = "Expected false"): void {
  if (actual !== false) {
    throw new AssertionError(message, actual, false);
  }
}

export function assertDefined<T>(actual: T | null | undefined, message = "Expected value to be defined"): asserts actual is T {
  if (actual === undefined || actual === null) {
    throw new AssertionError(message, actual, "defined");
  }
}

export function assertNull(actual: any, message = "Expected null"): void {
  if (actual !== null) {
    throw new AssertionError(message, actual, null);
  }
}

export function assertMatch(str: string, pattern: RegExp, message?: string): void {
  if (!pattern.test(str)) {
    throw new AssertionError(
      message || `Expected string "${str}" to match pattern ${pattern.toString()}`,
      str,
      pattern.toString()
    );
  }
}

export function assertNotMatch(str: string, pattern: RegExp, message?: string): void {
  if (pattern.test(str)) {
    throw new AssertionError(
      message || `Expected string "${str}" NOT to match pattern ${pattern.toString()}`,
      str,
      pattern.toString()
    );
  }
}

export function assertThrows(fn: () => any, expectedError?: string | RegExp, message?: string): void {
  let threw = false;
  let caughtError: any;
  try {
    fn();
  } catch (err: any) {
    threw = true;
    caughtError = err;
  }

  if (!threw) {
    throw new AssertionError(message || "Expected function to throw an error, but it did not throw.");
  }

  if (expectedError) {
    const errMsg = caughtError?.message || String(caughtError);
    if (typeof expectedError === "string") {
      if (!errMsg.includes(expectedError)) {
        throw new AssertionError(
          `Expected thrown error to contain "${expectedError}", but got "${errMsg}"`,
          errMsg,
          expectedError
        );
      }
    } else if (!expectedError.test(errMsg)) {
      throw new AssertionError(
        `Expected thrown error to match ${expectedError.toString()}, but got "${errMsg}"`,
        errMsg,
        expectedError.toString()
      );
    }
  }
}

export function expect(actual: any) {
  return {
    toBe(expected: any) {
      if (actual !== expected) {
        throw new AssertionError(`Expected ${JSON.stringify(expected)} (type: ${typeof expected}), got ${JSON.stringify(actual)} (type: ${typeof actual})`, actual, expected);
      }
    },
    toEqual(expected: any) {
      assertEquals(actual, expected);
    },
    toNotEqual(expected: any) {
      assertNotEquals(actual, expected);
    },
    toBeTruthy() {
      if (!actual) throw new AssertionError(`Expected truthy value, got ${JSON.stringify(actual)}`, actual, true);
    },
    toBeFalsy() {
      if (actual) throw new AssertionError(`Expected falsy value, got ${JSON.stringify(actual)}`, actual, false);
    },
    toBeNull() {
      if (actual !== null) throw new AssertionError(`Expected null, got ${JSON.stringify(actual)}`, actual, null);
    },
    toBeDefined() {
      if (actual === undefined || actual === null) throw new AssertionError(`Expected defined, got ${JSON.stringify(actual)}`, actual, "defined");
    },
    toBeUndefined() {
      if (actual !== undefined) throw new AssertionError(`Expected undefined, got ${JSON.stringify(actual)}`, actual, undefined);
    },
    toContain(item: any) {
      if (Array.isArray(actual)) {
        if (!actual.includes(item)) {
          throw new AssertionError(`Expected array to contain ${JSON.stringify(item)}, got ${JSON.stringify(actual)}`, actual, item);
        }
      } else if (typeof actual === "string") {
        if (!actual.includes(item)) {
          throw new AssertionError(`Expected string to contain "${item}", got "${actual}"`, actual, item);
        }
      } else if (actual && typeof actual === "object") {
        if (!(item in actual)) {
          throw new AssertionError(`Expected object to have property "${item}"`, actual, item);
        }
      } else {
        throw new AssertionError(`Cannot check containment on ${typeof actual}`);
      }
    },
    toNotContain(item: any) {
      if (Array.isArray(actual)) {
        if (actual.includes(item)) {
          throw new AssertionError(`Expected array NOT to contain ${JSON.stringify(item)}`, actual, item);
        }
      } else if (typeof actual === "string") {
        if (actual.includes(item)) {
          throw new AssertionError(`Expected string NOT to contain "${item}"`, actual, item);
        }
      }
    },
    toMatch(pattern: RegExp) {
      assertMatch(String(actual), pattern);
    },
    toNotMatch(pattern: RegExp) {
      assertNotMatch(String(actual), pattern);
    },
    toBeGreaterThan(n: number) {
      if (typeof actual !== "number" || actual <= n) {
        throw new AssertionError(`Expected ${actual} > ${n}`, actual, n);
      }
    },
    toBeGreaterThanOrEqual(n: number) {
      if (typeof actual !== "number" || actual < n) {
        throw new AssertionError(`Expected ${actual} >= ${n}`, actual, n);
      }
    },
    toBeLessThan(n: number) {
      if (typeof actual !== "number" || actual >= n) {
        throw new AssertionError(`Expected ${actual} < ${n}`, actual, n);
      }
    },
    toBeLessThanOrEqual(n: number) {
      if (typeof actual !== "number" || actual > n) {
        throw new AssertionError(`Expected ${actual} <= ${n}`, actual, n);
      }
    },
    toThrow(expectedError?: string | RegExp) {
      if (typeof actual !== "function") {
        throw new AssertionError("expect(fn).toThrow() requires a function");
      }
      assertThrows(actual, expectedError);
    }
  };
}
