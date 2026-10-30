const checks = new Map<string, () => boolean>();

export function registerUnsavedWork(id: string, check: () => boolean): () => void {
  checks.set(id, check);
  return () => {
    if (checks.get(id) === check) checks.delete(id);
  };
}

export function hasUnsavedWork(ids: readonly string[]): boolean {
  return ids.some((id) => checks.get(id)?.() ?? false);
}
