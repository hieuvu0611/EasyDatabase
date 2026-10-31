import { useState } from "react";
import { AlertTriangle, FolderOpen, Link2, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { Badge, Button, Checkbox, FormField, Input, ListRow, MenuButton, type MenuEntry } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { CheckpointEntry } from "./checkpointTypes";

interface Props {
  checkpoint: CheckpointEntry;
  canRestore: boolean;
  restoring?: boolean;
  onRestore: () => void;
  onReveal: () => void;
  onSave: (name: string, note: string) => Promise<void>;
  onDelete: (deleteFile: boolean) => Promise<void>;
}

type Mode = "view" | "edit" | "delete";

export function CheckpointRow({ checkpoint: cp, canRestore, restoring, onRestore, onReveal, onSave, onDelete }: Props) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>("view");
  const [name, setName] = useState(cp.name);
  const [note, setNote] = useState(cp.note);
  const [deleteFile, setDeleteFile] = useState(false);
  const isRemote = Boolean(cp.remote_key);
  const isAvailable = isRemote || cp.file_exists;
  const remoteLink = cp.remote_bucket ? `s3://${cp.remote_bucket}/${cp.remote_key}` : `s3://${cp.remote_key}`;
  const restoreReason = !canRestore ? t("restoreReadOnlyHint") : restoring ? t("restoringBackup") : !isAvailable ? t("checkpointFileMissing") : undefined;

  const startEdit = () => {
    setName(cp.name);
    setNote(cp.note);
    setMode("edit");
  };

  if (mode === "edit") {
    return (
      <div className="flex flex-col gap-3 p-3">
        <FormField label={t("ckNameLabel")} required>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("checkpointNamePlaceholder")} maxLength={100} />
        </FormField>
        <FormField label={t("ckNoteLabel")} optional>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("checkpointNotePlaceholder")} maxLength={1000} />
        </FormField>
        <div className="flex justify-end gap-2">
          <Button onClick={() => setMode("view")}>{t("cancelButton")}</Button>
          <Button
            variant="primary"
            disabled={!name.trim()}
            disabledReason={t("checkpointNeedName")}
            onClick={() => void onSave(name, note).then(() => setMode("view"))}
          >
            {t("saveButton")}
          </Button>
        </div>
      </div>
    );
  }

  const menu: MenuEntry[] = [
    { label: t("restoreCheckpointBtn"), icon: <RotateCcw size={14} style={{ color: "var(--icon-green)" }} />, disabled: restoreReason != null, onSelect: onRestore },
    ...(isRemote ? [] : [{ label: t("openFolderBtn"), icon: <FolderOpen size={14} style={{ color: "var(--icon-amber)" }} />, disabled: !cp.file_exists, onSelect: onReveal }]),
    { label: t("editCheckpointBtn"), icon: <Pencil size={14} style={{ color: "var(--icon-amber)" }} />, onSelect: startEdit },
    { separator: true },
    { label: t("deleteCheckpointBtn"), icon: <Trash2 size={14} style={{ color: "var(--icon-red)" }} />, danger: true, onSelect: () => setMode("delete") },
  ];

  const description = (
    <>
      {cp.note ? <span className="block truncate">{cp.note}</span> : null}
      <span className="block tabular-nums">{new Date(cp.created_at).toLocaleString()}</span>
      {isRemote ? (
        <span className="block truncate font-mono" title={remoteLink}>{remoteLink}</span>
      ) : (
        <span className="block truncate font-mono" title={cp.file_path} style={cp.file_exists ? undefined : { color: "var(--destructive)" }}>
          {!cp.file_exists && <AlertTriangle size={14} className="mr-1 inline align-text-bottom" />}
          {cp.file_exists ? cp.file_path : `${t("checkpointFileMissing")}: ${cp.file_path}`}
        </span>
      )}
    </>
  );

  return (
    <ListRow
      density="comfortable"
      role="listitem"
      label={cp.name}
      description={description}
      badges={
        <>
          <Badge size="xs" tone="neutral">{isRemote ? t("storageS3") : t("storageLocal")}</Badge>
          {cp.linked && (
            <Badge size="xs" tone="neutral" icon={<Link2 size={14} style={{ color: "var(--icon-teal)" }} />} title={t("checkpointLinkedBadgeTooltip")}>
              {t("checkpointLinkedBadge")}
            </Badge>
          )}
        </>
      }
      meta={
        <Button size="sm" icon={<RotateCcw size={14} style={{ color: "var(--icon-green)" }} />} onClick={onRestore} disabled={restoreReason != null} disabledReason={restoreReason}>
          {t("restoreCheckpointBtn")}
        </Button>
      }
      actions={<MenuButton items={menu} label={t("ckMoreActions")} icon="more-h" />}
      contextMenu={menu}
      confirm={
        mode === "delete"
          ? {
              message: cp.linked ? (
                t("checkpointLinkedDeleteHint")
              ) : (
                <Checkbox checked={deleteFile} onChange={(e) => setDeleteFile(e.target.checked)} label={t(isRemote ? "deleteS3ObjectToo" : "deleteFileToo")} />
              ),
              confirmLabel: t("confirmDeleteBtn"),
              onConfirm: () => void onDelete(deleteFile),
              onCancel: () => setMode("view"),
            }
          : undefined
      }
    />
  );
}
