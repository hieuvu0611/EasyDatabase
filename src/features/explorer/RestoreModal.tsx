import { useState } from "react";
import { Alert, Button, Checkbox, ConfirmDialog, FormField, Input, Modal } from "../../shared/ds";
import { open as nativeOpen } from "@tauri-apps/plugin-dialog";
import { useToast } from "../../shared/ui/Toast";
import { startDatabaseRestore } from "./backupApi";
import { useBackupStore } from "../../stores/backupStore";
import { useTranslation } from "../../hooks/useTranslation";
import { useConnectionStore } from "../connection/connectionStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { OperationContext } from "../cloud/OperationContext";
import { PathField } from "../cloud/PathField";
import { S3ObjectPicker } from "../cloud/S3ObjectPicker";
import { StorageField } from "../cloud/StorageField";
import { startS3Restore } from "../cloud/s3Jobs";
import type { StorageTarget } from "../cloud/s3Types";

interface Props {
  connId: string;
  dbName?: string;
  engine: string;
  onClose: () => void;
  onSuccess: () => void;
}

export function RestoreModal({ connId, dbName, engine, onClose, onSuccess }: Props) {
  const { t } = useTranslation();
  const ext = engine === "mongodb" ? ["json", "js", "jsonl"] : ["sql"];
  const [filePath, setFilePath] = useState("");
  const [storage, setStorage] = useState<StorageTarget>("local");
  const [s3Key, setS3Key] = useState<string | null>(null);
  const isS3Configured = useSettingsStore((s) => s.settings.backup.s3 != null);
  const isS3 = storage === "s3";
  const [continueOnError, setContinueOnError] = useState(false);
  const [error, setError] = useState("");
  const connection = useConnectionStore((c) => c.savedConnections.find((x) => x.id === connId));
  const chooseMongoTarget = engine === "mongodb" && !dbName;
  const [mongoTarget, setMongoTarget] = useState(connection?.database ?? "");
  const target = chooseMongoTarget ? mongoTarget.trim() : dbName;
  const envTag = String(connection?.advanced?.environment_tag ?? "");
  const isProduction = envTag === "production" || envTag === "prod";
  const confirmTarget = target || connection?.name || connection?.database || t("restoreTitleConn");
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const { toast } = useToast();
  const addJob = useBackupStore((s) => s.addJob);

  const handleBrowse = async () => {
    try {
      setError("");
      const selected = await nativeOpen({
        multiple: false,
        filters: [
          { name: "Backup File", extensions: ext },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      if (selected && typeof selected === "string") {
        setFilePath(selected);
      }
    } catch (e) {
      setError(String(e));
    }
  };

  const handleStartS3Restore = () => {
    if (!s3Key || !dbName) {
      setError(t("s3SelectObject"));
      return;
    }
    toast(t("restoreStartedSuccess"), "success");
    onSuccess();
    onClose();
    startS3Restore({ connId, namespace: dbName, engine }, s3Key, continueOnError).catch((e) =>
      toast(`${t("restoreStartFailed")}: ${e}`, "error"),
    );
  };

  const handleStartRestore = async () => {
    setIsConfirmOpen(false);
    if (isS3) return handleStartS3Restore();
    if (!filePath.trim()) {
      setError(t("fileNotFound"));
      return;
    }
    if (chooseMongoTarget && !target) {
      setError(t("bkRestoreMongoTargetRequired"));
      return;
    }
    setError("");
    try {
      const restoreId = await startDatabaseRestore(
        connId,
        filePath.trim(),
        target,
        continueOnError
      );

      addJob({
        id: restoreId,
        type: "restore",
        connId,
        dbName: target,
        filePath: filePath.trim(),
        outputPath: filePath.trim(),
        status: "running",
        progress: 0,
        startTime: Date.now(),
      });

      toast(t("restoreStartedSuccess"), "success");
      onSuccess();
      onClose();
    } catch (e) {
      setError(String(e));
      toast(`${t("restoreStartFailed")}: ${e}`, "error");
    }
  };

  const title = dbName
    ? (engine === "postgres" ? `${t("restoreTitleSchema")}: ${dbName}` : `${t("restoreTitleDb")}: ${dbName}`)
    : t("restoreTitleConn");
  const disabledReason = isS3
    ? (s3Key ? undefined : t("s3SelectObject"))
    : !filePath.trim() ? t("bkNeedRestoreFile")
      : chooseMongoTarget && !target ? t("bkRestoreMongoTargetRequired") : undefined;
  const source = isS3 ? (s3Key ?? "") : filePath.trim();

  return (
    <>
      <Modal
        title={title}
        icon="upload"
        tone="warning"
        size="md"
        minWidth={380}
        onClose={onClose}
        footer={
          <>
            <Button onClick={onClose}>{t("cancelButton")}</Button>
            <Button variant="destructive" icon="upload" onClick={() => setIsConfirmOpen(true)} disabled={disabledReason != null} disabledReason={disabledReason}>
              {t("startRestoreBtn")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {error && <Alert tone="destructive" details={error} onDismiss={() => setError("")}>{t("restoreStartFailed")}</Alert>}
          <OperationContext connId={connId} engine={engine} namespace={dbName} />
          {chooseMongoTarget && (
            <FormField label={t("bkRestoreMongoTarget")} required>
              <Input mono value={mongoTarget} onChange={(e) => setMongoTarget(e.target.value)} />
            </FormField>
          )}
          <Alert tone="warning" title={t("warningLabel")}>{t("restoreWarningDesc")}</Alert>
          <StorageField value={storage} isS3Available={isS3Configured && Boolean(dbName)} onChange={setStorage} />
          {isS3 && dbName ? (
            <FormField label={t("s3SelectObject")} required>
              <S3ObjectPicker namespace={dbName} selectedKey={s3Key} onSelect={setS3Key} />
            </FormField>
          ) : (
            <PathField
              label={t("restoreFilePathLabel")}
              required
              value={filePath}
              onChange={setFilePath}
              onBrowse={handleBrowse}
              placeholder={t("selectBackupFileDesc")}
            />
          )}
          <Checkbox
            checked={continueOnError}
            onChange={(e) => setContinueOnError(e.target.checked)}
            label={t("continueOnErrorLabel")}
          />
        </div>
      </Modal>
      <ConfirmDialog
        open={isConfirmOpen}
        title={t("bkRestoreConfirmTitle")}
        confirmLabel={t("startRestoreBtn")}
        confirmIcon="upload"
        variant="destructive-primary"
        confirmText={isProduction ? confirmTarget : undefined}
        impact={[{ label: t("operationTarget"), value: confirmTarget, tone: "destructive" }]}
        alert={{ body: t("restoreWarningDesc") }}
        onConfirm={() => void handleStartRestore()}
        onCancel={() => setIsConfirmOpen(false)}
      >
        <p className="ed-t-body m-0 break-all">
          {t("bkRestoreSource")}: <span className="font-mono">{source}</span>
        </p>
      </ConfirmDialog>
    </>
  );
}
