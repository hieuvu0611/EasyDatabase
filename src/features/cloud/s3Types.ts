/** Mirrors `RemoteObject` in src-tauri/src/cloud/s3.rs. */
export interface RemoteObject {
  key: string;
  size: number;
  last_modified: string;
}

export type StorageTarget = "local" | "s3";
