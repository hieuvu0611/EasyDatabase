import { invoke } from "@tauri-apps/api/core";
import type { SavedQuery } from "../../stores/savedQueriesStore";

export const listSavedQueries = (): Promise<SavedQuery[]> =>
  invoke<SavedQuery[]>("list_saved_queries");

export const createSavedQuery = (name: string, sql: string): Promise<SavedQuery> =>
  invoke<SavedQuery>("create_saved_query", { name, sql });

export const updateSavedQuery = (id: string, name: string, sql: string): Promise<SavedQuery> =>
  invoke<SavedQuery>("update_saved_query", { id, name, sql });

export const deleteSavedQuery = (id: string): Promise<void> =>
  invoke<void>("delete_saved_query", { id });
