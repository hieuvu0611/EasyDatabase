import { useState } from "react";
import { createPortal } from "react-dom";
import { save as nativeSave } from "@tauri-apps/plugin-dialog";
import { Button, FormField, Input } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { PathField } from "../cloud/PathField";
import { StorageField } from "../cloud/StorageField";
import type { StorageTarget } from "../cloud/s3Types";
import { backupExtension, backupFileName, defaultBackupPath, startCheckpointBackup, startCheckpointS3Backup } from "./checkpointJobs";
import type { CheckpointTarget } from "./checkpointJobs";

interface Props {
  target: CheckpointTarget;
  defaultDir: string | null;
  isS3Available: boolean;
  /** Modal footer element the primary action is rendered into. */
  footerSlot: HTMLElement | null;
}

/** Run a new backup now and save it as a named version. */
export function BackupVersionForm({ target, defaultDir, isS3Available, footerSlot }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { namespace, engine } = target;
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [filePath, setFilePath] = useState("");
  const [storage, setStorage] = useState<StorageTarget>("local");
  const isS3 = storage === "s3";
  const hasDestination = isS3 || filePath.trim() !== "" || defaultDir != null;
  const disabledReason = !name.trim() ? t("checkpointNeedName") : !hasDestination ? t("checkpointNeedPath") : null;

  const resolvePath = async () => {
    if (filePath.trim()) return filePath.trim();
    return defaultDir ? defaultBackupPath(defaultDir, namespace, name, engine) : null;
  };

  const handleBrowse = async () => {
    try {
      const ext = backupExtension(engine);
      const selected = await nativeSave({
        defaultPath: (await resolvePath()) ?? `${namespace}.${ext}`,
        filters: [{ name: "Backup File", extensions: [ext] }],
      });
      if (selected) setFilePath(selected);
    } catch (e) {
      toast(`${t("failedSaveDialog")}: ${e}`, "error");
    }
  };

  const runBackup = async (version: { name: string; note: string }) => {
    if (isS3) return startCheckpointS3Backup(target, { ...version, fileName: backupFileName(namespace, version.name, engine) });
    const path = await resolvePath();
    if (!path) {
      toast(t("errorSelectSavePath"), "error");
      return false;
    }
    setFilePath("");
    return startCheckpointBackup(target, { ...version, filePath: path });
  };

  const handleCreate = async () => {
    const version = { name: name.trim(), note: note.trim() };
    setName("");
    setNote("");
    toast(t("checkpointBackupStarted"), "success");
    try {
      if (await runBackup(version)) toast(`${t("checkpointSaved")}: ${version.name}`, "success");
    } catch (e) {
      toast(`${t("checkpointFailed")}: ${e}`, "error");
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <FormField label={t("ckNameLabel")} required>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("checkpointNamePlaceholder")} maxLength={100} />
      </FormField>
      <FormField label={t("ckNoteLabel")} optional>
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("checkpointNotePlaceholder")} maxLength={1000} />
      </FormField>
      <StorageField value={storage} isS3Available={isS3Available} onChange={setStorage} />
      {!isS3 && (
        <PathField
          label={t("checkpointPathLabel")}
          value={filePath}
          onChange={setFilePath}
          onBrowse={() => void handleBrowse()}
          placeholder={defaultDir ?? undefined}
          hint={t("checkpointSavePathTooltip")}
        />
      )}
      {footerSlot && createPortal(
        <Button
          variant="primary"
          icon="download"
          onClick={() => void handleCreate()}
          disabled={disabledReason != null}
          disabledReason={disabledReason ?? undefined}
        >
          {t("createCheckpointBtn")}
        </Button>,
        footerSlot,
      )}
    </div>
  );
}
