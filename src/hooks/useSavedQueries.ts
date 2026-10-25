import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SavedQuery } from "../stores/savedQueriesStore";
import { useSavedQueriesStore } from "../stores/savedQueriesStore";

export function useSavedQueries() {
  const queries = useSavedQueriesStore((s) => s.queries);
  const setQueries = useSavedQueriesStore((s) => s.setQueries);
  const addQuery = useSavedQueriesStore((s) => s.addQuery);
  const removeQuery = useSavedQueriesStore((s) => s.removeQuery);
  const updateQuery = useSavedQueriesStore((s) => s.updateQuery);

  const load = useCallback(async () => {
    try {
      const queriesList = await invoke<SavedQuery[]>("list_saved_queries");
      setQueries(queriesList);
    } catch (e) {
      console.error("Failed to load saved queries:", e);
    }
  }, [setQueries]);

  const save = useCallback(async (name: string, sql: string): Promise<SavedQuery> => {
    const q = await invoke<SavedQuery>("create_saved_query", { name, sql });
    addQuery(q);
    return q;
  }, [addQuery]);

  const remove = useCallback(async (id: string) => {
    await invoke("delete_saved_query", { id });
    removeQuery(id);
  }, [removeQuery]);

  const update = useCallback(async (id: string, name: string, sql: string): Promise<SavedQuery> => {
    const q = await invoke<SavedQuery>("update_saved_query", { id, name, sql });
    updateQuery(q);
    return q;
  }, [updateQuery]);

  return { load, save, remove, update, queries };
}
