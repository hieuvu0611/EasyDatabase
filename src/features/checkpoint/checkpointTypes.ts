/** Mirrors `CheckpointEntry` in src-tauri/src/checkpoint/mod.rs. */
export interface CheckpointEntry {
  id: string;
  connection_id: string;
  engine: string;
  namespace: string;
  name: string;
  note: string;
  file_path: string;
  created_at: string;
  file_exists: boolean;
  /** Set when the backup lives on S3; `file_path` is then a deleted staging file. */
  remote_key?: string;
  /** Bucket of `remote_key` for linked `s3://` versions; absent = configured bucket. */
  remote_bucket?: string;
  /** Recorded from a typed link: someone else's file, never deleted with the version. */
  linked?: boolean;
}
