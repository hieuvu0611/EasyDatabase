import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useSafeTimeout } from "./useSafeTimeout";

describe("useSafeTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the callback after the delay", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const { result } = renderHook(() => useSafeTimeout());

    result.current(fn, 1500);
    vi.advanceTimersByTime(1500);

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("cancels the pending callback on unmount", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const { result, unmount } = renderHook(() => useSafeTimeout());

    result.current(fn, 1500);
    unmount();
    vi.advanceTimersByTime(1500);

    expect(fn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replaces a pending callback when rescheduled", () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    const { result } = renderHook(() => useSafeTimeout());

    result.current(first, 1500);
    result.current(second, 1500);
    vi.advanceTimersByTime(1500);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("returns a stable scheduler across renders", () => {
    const { result, rerender } = renderHook(() => useSafeTimeout());
    const initial = result.current;

    rerender();

    expect(result.current).toBe(initial);
  });
});
