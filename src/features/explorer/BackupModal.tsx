import { useState } from "react";
import { Button, Alert, FormField, Input, Modal } from "../../shared/ds";
import { save as nativeSave } from "@tauri-apps/plugin-dialog";
import { useToast } from "../../shared/ui/Toast";
import { switchMongoDb } from "./schemaApi";
import { startDatabaseBackup } from "./backupApi";
import { useBackupStore } from "../../stores/backupStore";
import { useTranslation } from "../../hooks/useTranslation";
import { useSettingsStore } from "../../stores/settingsStore";
import { OperationContext } from "../cloud/OperationContext";
import { PathField } from "../cloud/PathField";
import { StorageField } from "../cloud/StorageField";
import { startS3Backup } from "../cloud/s3Jobs";
import type { StorageTarget } from "../cloud/s3Types";

interface Props {
  connId: string;
  dbName?: string;
  engine: string;
  onClose: () => void;
  onSuccess: () => void;
}

export function BackupModal({ connId, dbName, engine, onClose, onSuccess }: Props) {
  const { t } = useTranslation();
  const ext = engine === "mongodb" ? "json" : "sql";
  const defaultFileName = dbName ? `${dbName}_backup.${ext}` : `backup.${ext}`;
  const [filePath, setFilePath] = useState("");
  const [storage, setStorage] = useState<StorageTarget>("local");
  const [s3FileName, setS3FileName] = useState(defaultFileName);
  const isS3Configured = useSettingsStore((s) => s.settings.backup.s3 != null);
  const isS3 = storage === "s3";
  const [error, setError] = useState("");
  const { toast } = useToast();
  const addJob = useBackupStore((s) => s.addJob);

  const handleBrowse = async () => {
    try {
      setError("");
      const selected = await nativeSave({
        defaultPath: defaultFileName,
        filters: [
          { name: "Backup File", extensions: [ext] },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      if (selected) {
        setFilePath(selected);
      }
    } catch (e) {
      setError(`${t("failedSaveDialog")}: ${e}`);
    }
  };

  const handleStartS3Backup = async () => {
    if (!dbName) {
      setError(t("s3NeedsDatabase"));
      return;
    }
    toast(t("backupStartedSuccess"), "success");
    onSuccess();
    onClose();
    try {
      const uploaded = await startS3Backup({ connId, namespace: dbName, engine }, s3FileName.trim());
      toast(uploaded ? `${t("s3UploadDone")}: ${uploaded.key}` : t("s3UploadFailed"), uploaded ? "success" : "error");
    } catch (e) {
      toast(`${t("s3UploadFailed")}: ${e}`, "error");
    }
  };

  const handleStartBackup = async () => {
    if (isS3) return handleStartS3Backup();
    if (!filePath.trim()) {
      setError(t("errorSelectSavePath"));
      return;
    }
    setError("");
    try {
      // For MongoDB and Postgres, if a dbName is provided, switch to it first
      if ((engine === "mongodb" || engine === "postgres") && dbName) {
        await switchMongoDb(connId, dbName);
      }
      
      const backupId = await startDatabaseBackup(connId, filePath.trim(), dbName);

      addJob({
        id: backupId,
        type: "backup",
        connId,
        dbName,
        filePath: filePath.trim(),
        outputPath: filePath.trim(),
        status: "running",
        progress: 0,
        startTime: Date.now(),
      });

      toast(t("backupStartedSuccess"), "success");
      onSuccess();
      onClose();
    } catch (e) {
      setError(String(e));
      toast(`${t("backupStartFailed")}: ${e}`, "error");
    }
  };

  const title = dbName
    ? (engine === "postgres" ? `${t("backupTitleSchema")}: ${dbName}` : `${t("backupTitleDb")}: ${dbName}`)
    : t("backupTitleConn");
  const disabledReason = isS3
    ? (s3FileName.trim() ? undefined : t("bkNeedFileName"))
    : (filePath.trim() ? undefined : t("errorSelectSavePath"));

  return (
    <Modal
      title={title}
      icon="download"
      size="md"
      minWidth={380}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancelButton")}</Button>
          <Button variant="primary" icon="download" onClick={handleStartBackup} disabled={disabledReason != null} disabledReason={disabledReason}>
            {t("startBackupBtn")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert tone="destructive" details={error} onDismiss={() => setError("")}>{t("backupStartFailed")}</Alert>}
        <OperationContext connId={connId} engine={engine} namespace={dbName} />
        <StorageField value={storage} isS3Available={isS3Configured && Boolean(dbName)} onChange={setStorage} />
        {isS3 ? (
          <FormField label={t("s3FileName")} required>
            <Input mono value={s3FileName} onChange={(e) => setS3FileName(e.target.value)} />
          </FormField>
        ) : (
          <PathField
            label={t("savePathDestinationLabel")}
            required
            value={filePath}
            onChange={setFilePath}
            onBrowse={handleBrowse}
            placeholder={`/path/to/${defaultFileName}`}
            hint={`${t("chooseSavePathDesc")} (.${ext})`}
          />
        )}
      </div>
    </Modal>
  );
}
