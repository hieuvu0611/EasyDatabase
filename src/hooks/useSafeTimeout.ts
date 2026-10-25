import { useCallback, useEffect, useRef } from "react";

/**
 * Returns a stable `schedule(fn, ms)` that behaves like setTimeout, except:
 * - scheduling again cancels the previous pending callback;
 * - the pending callback is cancelled when the component unmounts.
 */
export function useSafeTimeout(): (fn: () => void, ms: number) => void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  return useCallback((fn: () => void, ms: number) => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      fn();
    }, ms);
  }, []);
}
