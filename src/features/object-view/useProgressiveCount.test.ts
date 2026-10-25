import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useProgressiveCount } from "./useProgressiveCount";

/** Each chunk schedules the next one from an effect, so step timers one act() at a time. */
function flushChunks() {
  for (let i = 0; i < 10 && vi.getTimerCount() > 0; i++) act(() => vi.advanceTimersToNextTimer());
}

describe("useProgressiveCount", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("starts with one chunk and grows by a chunk per task until it covers the total", () => {
    const { result } = renderHook(() => useProgressiveCount(120, "a", 50));
    expect(result.current).toBe(50);
    act(() => vi.advanceTimersToNextTimer());
    expect(result.current).toBe(100);
    act(() => vi.advanceTimersToNextTimer());
    expect(result.current).toBe(120);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never exceeds a small total", () => {
    const { result } = renderHook(() => useProgressiveCount(10, "a", 50));
    expect(result.current).toBe(10);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the grown count when only the total changes (same reset key, e.g. a refresh)", () => {
    const { result, rerender } = renderHook(({ total }) => useProgressiveCount(total, "a", 50), { initialProps: { total: 120 } });
    flushChunks();
    rerender({ total: 110 });
    expect(result.current).toBe(110);
  });

  it("restarts from one chunk when the reset key changes", () => {
    const { result, rerender } = renderHook(({ k }) => useProgressiveCount(120, k, 50), { initialProps: { k: "a" } });
    flushChunks();
    expect(result.current).toBe(120);
    rerender({ k: "b" });
    expect(result.current).toBe(50);
  });
});
