import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import { listCheckpoints } from "./checkpointApi";
import type { CheckpointEntry } from "./checkpointTypes";

/** Bumped whenever a version is recorded in the background, so open lists reload. */
export const useCheckpointRevision = create<{ revision: number; bump: () => void }>((set) => ({
  revision: 0,
  bump: () => set((s) => ({ revision: s.revision + 1 })),
}));

/** Versions of one namespace, newest first. */
export function useCheckpoints(connId: string, namespace: string) {
  const [checkpoints, setCheckpoints] = useState<CheckpointEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const revision = useCheckpointRevision((s) => s.revision);

  const reload = useCallback(async () => {
    try {
      setCheckpoints(await listCheckpoints(connId, namespace));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [connId, namespace]);

  useEffect(() => {
    void reload();
  }, [reload, revision]);

  const replace = useCallback((entry: CheckpointEntry) => {
    setCheckpoints((prev) => prev.map((cp) => (cp.id === entry.id ? entry : cp)));
  }, []);

  const remove = useCallback((id: string) => {
    setCheckpoints((prev) => prev.filter((cp) => cp.id !== id));
  }, []);

  return { checkpoints, error, replace, remove };
}
