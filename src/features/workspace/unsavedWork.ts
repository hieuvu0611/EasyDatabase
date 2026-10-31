import { useEffect, useRef } from "react";

const checks = new Map<string, Set<() => boolean>>();

export function registerUnsavedWork(id: string, check: () => boolean): () => void {
  const group = checks.get(id) ?? new Set();
  group.add(check);
  checks.set(id, group);
  return () => {
    group.delete(check);
    if (group.size === 0 && checks.get(id) === group) checks.delete(id);
  };
}

export function hasUnsavedWork(ids: readonly string[]): boolean {
  return ids.some((id) => [...(checks.get(id) ?? [])].some((check) => check()));
}

export function useUnsavedDraft(id: string | undefined, dirty: boolean): void {
  const latest = useRef(dirty);
  latest.current = dirty;
  useEffect(() => id ? registerUnsavedWork(id, () => latest.current) : undefined, [id]);
}
