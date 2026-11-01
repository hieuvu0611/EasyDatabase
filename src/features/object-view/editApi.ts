import { invoke } from "@tauri-apps/api/core";
import type {
  DeleteRowInput,
  InsertRowInput,
  QueryResult,
  UpdateRowInput,
} from "../../shared/types";

export const insertRow = (connId: string, input: InsertRowInput) =>
  invoke<QueryResult>("insert_row", { connId, input });

export const updateRow = (connId: string, input: UpdateRowInput) =>
  invoke<QueryResult>("update_row", { connId, input });

export const deleteRow = (connId: string, input: DeleteRowInput) =>
  invoke<QueryResult>("delete_row", { connId, input });

export const insertDocument = (
  connId: string,
  input: {
    collection: string;
    namespace?: string;
    document: Record<string, unknown>;
  }
) => invoke<QueryResult>("insert_document", { connId, input });

export const replaceDocument = (
  connId: string,
  input: {
    collection: string;
    namespace?: string;
    filter: Record<string, unknown>;
    replacement: Record<string, unknown>;
  }
) => invoke<QueryResult>("replace_document", { connId, input });

export const deleteDocuments = (
  connId: string,
  input: {
    collection: string;
    namespace?: string;
    filter: Record<string, unknown>;
  }
) => invoke<QueryResult>("delete_documents", { connId, input });
