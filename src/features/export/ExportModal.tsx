import { useState } from "react";
import { open as nativeOpen, save as nativeSave } from "@tauri-apps/plugin-dialog";
import { Alert, Button, Modal } from "../../shared/ds";
import { PathField } from "../cloud/PathField";
import { useToast } from "../../shared/ds";
import { useBackupStore } from "../../stores/backupStore";
import { useTranslation } from "../../hooks/useTranslation";
import { startTableExport } from "./exportApi";
import { defaultFileName, swapExtension } from "./exportPaths";
import { ExportOptionsFields } from "./ExportOptionsFields";
import { TablePicker } from "./TablePicker";
import { DEFAULT_EXPORT_OPTIONS, FORMAT_EXTENSION, type ExportOptions } from "./types";

export interface ExportTarget {
  connId: string;
  /** Schema (Postgres) or database (MySQL/MongoDB) the tables belong to. */
  namespace?: string;
  tables: string[];
  initialSelection: string[];
  /** Whether the engine can export as SQL INSERT statements. */
  supportsSql: boolean;
}

interface Props extends ExportTarget {
  onClose: () => void;
}

export function ExportModal({ connId, namespace, tables, initialSelection, supportsSql, onClose }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const addJob = useBackupStore((s) => s.addJob);
  const updateJob = useBackupStore((s) => s.updateJob);

  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialSelection));
  const [options, setOptions] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS);
  const [outputPath, setOutputPath] = useState("");
  const [error, setError] = useState("");
  const [isStarting, setIsStarting] = useState(false);

  // Keep tree order so multi-table exports run in the order the user sees.
  const selectedTables = tables.filter((name) => selected.has(name));
  const isSingle = selectedTables.length === 1;
  const ext = FORMAT_EXTENSION[options.format];

  const changeSelection = (next: Set<string>) => {
    // One table saves to a file, several to a folder: a stale path means the wrong kind.
    const wasSingle = selected.size === 1;
    if (wasSingle !== (next.size === 1)) setOutputPath("");
    setSelected(next);
  };

  const changeOptions = (next: ExportOptions) => {
    if (isSingle && outputPath) setOutputPath(swapExtension(outputPath, options.format, next.format));
    setOptions(next);
  };

  const handleBrowse = async () => {
    setError("");
    try {
      const picked = isSingle
        ? await nativeSave({
            defaultPath: defaultFileName(selectedTables[0], options.format),
            filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
          })
        : await nativeOpen({ directory: true, multiple: false });
      if (typeof picked === "string") setOutputPath(picked);
    } catch (e) {
      setError(`${t("failedSaveDialog")}: ${e}`);
    }
  };

  const handleStart = async () => {
    if (selectedTables.length === 0) return setError(t("exportErrorNoTables"));
    const path = outputPath.trim();
    if (!path) return setError(t("exportErrorNoPath"));

    setError("");
    setIsStarting(true);
    const jobId = crypto.randomUUID();
    addJob({
      id: jobId,
      type: "export",
      connId,
      dbName: namespace,
      filePath: path,
      outputPath: path,
      status: "running",
      progress: 0,
      rows: 0,
      startTime: Date.now(),
    });
    try {
      await startTableExport({ jobId, connId, namespace, tables: selectedTables, outputPath: path, options });
      toast(t("exportStarted"), "success");
      onClose();
    } catch (e) {
      updateJob(jobId, "failed", String(e));
      setError(String(e));
      toast(`${t("exportStartFailed")}: ${e}`, "error");
    } finally {
      setIsStarting(false);
    }
  };

  const disabledReason =
    selectedTables.length === 0 ? t("exportErrorNoTables") : !outputPath.trim() ? t("exportErrorNoPath") : undefined;
  const destination = outputPath.trim();
  const isOne = selectedTables.length === 1;
  const summaryKey = destination
    ? (isOne ? "exportSummaryOne" : "exportSummary")
    : (isOne ? "exportSummaryOneNoDest" : "exportSummaryNoDest");
  const summaryText = t(summaryKey)
    .replace("{count}", String(selectedTables.length))
    .replace("{format}", options.format.toUpperCase())
    .replace("{dest}", destination);

  return (
    <Modal
      title={namespace ? `${t("exportTitle")}: ${namespace}` : t("exportTitle")}
      icon="download"
      size="lg"
      minWidth={380}
      minHeight={420}
      onClose={onClose}
      footerStart={
        <span className="ed-t-body block max-w-[320px] truncate text-[var(--text-secondary)]" title={summaryText}>
          {summaryText}
        </span>
      }
      footer={
        <>
          <Button onClick={onClose}>{t("cancelButton")}</Button>
          <Button
            variant="primary"
            icon="download"
            loading={isStarting}
            onClick={handleStart}
            disabled={disabledReason != null}
            disabledReason={disabledReason}
          >
            {t("exportStartBtn")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert tone="destructive" details={error} onDismiss={() => setError("")}>{t("exportStartFailed")}</Alert>}
        <div className="@container">
          <div className="grid grid-cols-1 gap-4 @xl:grid-cols-2">
            <div className="flex min-h-0 flex-col">
              <TablePicker tables={tables} selected={selected} onChange={changeSelection} />
            </div>
            <div className="flex flex-col gap-4">
              <ExportOptionsFields options={options} onChange={changeOptions} supportsSql={supportsSql} />
              <PathField
                label={isSingle ? t("exportFileLabel") : t("exportFolderLabel")}
                required
                value={outputPath}
                placeholder={isSingle ? t("exportFileLabel") : t("exportFolderLabel")}
                onChange={setOutputPath}
                onBrowse={handleBrowse}
                hint={isSingle ? undefined : t("exportFolderDesc").replace("{ext}", ext)}
              />
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
