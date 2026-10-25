import { invoke } from "@tauri-apps/api/core";
import type { CheckpointEntry } from "./checkpointTypes";

export const listCheckpoints = (connId: string, namespace: string) =>
  invoke<CheckpointEntry[]>("list_checkpoints", { connId, namespace });

export const addCheckpoint = (input: { connId: string; namespace: string; name: string; note: string; filePath: string; remoteKey?: string }) =>
  invoke<CheckpointEntry>("add_checkpoint", { input });

/** `link`: an absolute local path or `s3://bucket/key`. */
export const linkCheckpoint = (input: { connId: string; namespace: string; name: string; note: string; link: string }) =>
  invoke<CheckpointEntry>("link_checkpoint", { input });

export const updateCheckpoint = (input: { connId: string; checkpointId: string; name: string; note: string }) =>
  invoke<CheckpointEntry>("update_checkpoint", { input });

export const deleteCheckpoint = (connId: string, checkpointId: string, deleteFile: boolean) =>
  invoke<void>("delete_checkpoint", { connId, checkpointId, deleteFile });
