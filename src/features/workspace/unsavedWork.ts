import { useEffect, useRef } from "react";

const checks = new Map<string, Set<() => boolean>>();
const listeners = new Set<() => void>();
let version = 0;

function notify() {
  version += 1;
  listeners.forEach((cb) => cb());
}

export function subscribeUnsavedWork(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getUnsavedWorkVersion(): number {
  return version;
}

export function registerUnsavedWork(id: string, check: () => boolean): () => void {
  const group = checks.get(id) ?? new Set();
  group.add(check);
  checks.set(id, group);
  notify();
  return () => {
    group.delete(check);
    if (group.size === 0 && checks.get(id) === group) checks.delete(id);
    notify();
  };
}

export function hasUnsavedWork(ids: readonly string[]): boolean {
  return ids.some((id) => [...(checks.get(id) ?? [])].some((check) => check()));
}

export function useUnsavedDraft(id: string | undefined, dirty: boolean): void {
  const latest = useRef(dirty);
  latest.current = dirty;
  useEffect(() => {
    if (!id) return;
    return registerUnsavedWork(id, () => latest.current);
  }, [id]);
  useEffect(() => {
    latest.current = dirty;
    notify();
  }, [dirty]);
}
