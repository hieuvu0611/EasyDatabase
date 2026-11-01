import { useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Alert, Badge, EmptyState, SearchField } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { deleteS3Backup } from "../cloud/s3Api";
import { deleteCheckpoint, updateCheckpoint } from "./checkpointApi";
import { startCheckpointRestore, type CheckpointTarget } from "./checkpointJobs";
import type { CheckpointEntry } from "./checkpointTypes";
import type { useCheckpoints } from "./useCheckpoints";
import { CheckpointRow } from "./CheckpointRow";
import { RestoreConfirmBar } from "./RestoreConfirmBar";

interface Props {
  target: CheckpointTarget;
  versions: ReturnType<typeof useCheckpoints>;
  isReadOnly: boolean;
  isProduction: boolean;
}

/** The saved versions of one namespace: restore, rename, reveal or delete them. */
export function CheckpointRestorePanel({ target, versions, isReadOnly, isProduction }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { checkpoints, error, replace, remove } = versions;
  const [restoreTarget, setRestoreTarget] = useState<CheckpointEntry | null>(null);
  const [restoring, setRestoring] = useState(false);
  const restoreInFlight = useRef(false);
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const shown = query ? checkpoints.filter((cp) => `${cp.name} ${cp.note}`.toLowerCase().includes(query)) : checkpoints;

  const handleRestore = async () => {
    if (!restoreTarget || restoreInFlight.current) return;
    restoreInFlight.current = true;
    setRestoring(true);
    setRestoreTarget(null);
    try {
      const succeeded = await startCheckpointRestore(target, restoreTarget);
      if (succeeded) {
        toast(t(restoreTarget.remote_key ? "restoreCompleted" : "restoreStartedSuccess"), "success");
      }
    } catch (e) {
      toast(`${t("restoreFailed")}: ${e}`, "error");
    } finally {
      restoreInFlight.current = false;
      setRestoring(false);
    }
  };

  const handleSave = async (cp: CheckpointEntry, nextName: string, nextNote: string) => {
    try {
      replace(await updateCheckpoint({ connId: target.connId, checkpointId: cp.id, name: nextName, note: nextNote }));
    } catch (e) {
      toast(String(e), "error");
      throw e;
    }
  };

  const handleDelete = async (cp: CheckpointEntry, deleteFile: boolean) => {
    try {
      // Linked versions point at someone else's file: only forget the record.
      const shouldDeleteFile = deleteFile && !cp.linked;
      if (shouldDeleteFile && cp.remote_key) await deleteS3Backup(cp.remote_key);
      await deleteCheckpoint(target.connId, cp.id, shouldDeleteFile && !cp.remote_key);
      remove(cp.id);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const handleReveal = (cp: CheckpointEntry) =>
    revealItemInDir(cp.file_path).catch((e) => toast(String(e), "error"));

  return (
    <div className="flex flex-col gap-3">
      {isReadOnly && <Alert tone="warning" compact>{t("restoreReadOnlyHint")}</Alert>}

      {restoreTarget && (
        <RestoreConfirmBar
          namespace={target.namespace}
          versionName={restoreTarget.name}
          isProduction={isProduction}
          onConfirm={() => void handleRestore()}
          onCancel={() => setRestoreTarget(null)}
        />
      )}

      {error && <Alert tone="destructive" details={error}>{t("loadCheckpointsFailed")}</Alert>}

      {checkpoints.length === 0 ? (
        <EmptyState size="inline" icon="history" title={t("noCheckpoints")} description={t("checkpointRestoreTabHint")} />
      ) : (
        <>
          <SearchField
            value={filter}
            onValueChange={setFilter}
            placeholder={t("ckFilterPlaceholder")}
            aria-label={t("ckFilterPlaceholder")}
            trailing={<Badge size="xs" mono>{shown.length}</Badge>}
          />
          {shown.length === 0 ? (
            <EmptyState size="inline" icon="search" title={t("ckNoMatch")} />
          ) : (
            <div role="list" className="flex flex-col rounded-[var(--radius-surface-compact)] border border-[var(--separator)]">
              {shown.map((cp) => (
                <CheckpointRow
                  key={cp.id}
                  checkpoint={cp}
                  canRestore={!isReadOnly}
                  restoring={restoring}
                  onRestore={() => setRestoreTarget(cp)}
                  onReveal={() => void handleReveal(cp)}
                  onSave={(n, nt) => handleSave(cp, n, nt)}
                  onDelete={(deleteFile) => handleDelete(cp, deleteFile)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
