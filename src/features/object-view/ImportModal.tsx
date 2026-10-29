import { useState, useEffect } from "react";
import { Alert, Button, Modal, Skeleton, Tabs } from "../../shared/ds";
import { open as nativeOpen } from "@tauri-apps/plugin-dialog";
import {
  importCsvData,
  importJsonData,
  importRawCsvData,
  importRawJsonData,
  getCsvHeaders,
  getJsonKeys,
  getCsvHeadersFromString,
  getJsonKeysFromString,
  describeTable,
  ensureMongoDb,
} from "./objectApi";
import { useToast } from "../../shared/ui/Toast";
import type { ColumnInfo, DbType } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";
import { ImportSourceStep, type ImportFileType, type ImportSource } from "./ImportSourceStep";
import { ImportMappingStep } from "./ImportMappingStep";

type Step = "source" | "mapping" | "confirm";
const STEPS: Step[] = ["source", "mapping", "confirm"];

interface Props {
  connId: string;
  table: string;
  database?: string;
  engine?: DbType;
  onClose: () => void;
  onSuccess: () => void;
}

export function ImportModal({ connId, table, database, engine, onClose, onSuccess }: Props) {
  const { t } = useTranslation();
  const [importSource, setImportSource] = useState<ImportSource>("file");
  const [directContent, setDirectContent] = useState("");

  const [filePath, setFilePath] = useState("");
  const [fileType, setFileType] = useState<ImportFileType>("csv");
  const [fileHeaders, setFileHeaders] = useState<string[]>([]);
  const [dbColumns, setDbColumns] = useState<ColumnInfo[]>([]);
  const [mappings, setMappings] = useState<Record<string, string>>({}); // DB Column -> File Header
  
  const [step, setStep] = useState<Step>("source");
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const { toast } = useToast();

  // Load DB columns on mount
  useEffect(() => {
    setLoadingSchema(true);
    (database && engine ? ensureMongoDb({ connId, engine, database }) : Promise.resolve())
      .then(() => describeTable(connId, table, database))
      .then((cols) => {
        setDbColumns(cols);
        // Initialize empty mappings
        const initMap: Record<string, string> = {};
        cols.forEach((c) => {
          initMap[c.name] = "";
        });
        setMappings(initMap);
      })
      .catch((e) => setError(`${t("failedLoadTableStructure")}: ${e}`))
      .finally(() => setLoadingSchema(false));
  }, [connId, table, database, engine]);

  // Handle select file
  const handleSelectFile = async () => {
    try {
      const selected = await nativeOpen({
        multiple: false,
        filters: [
          { name: "Data Files", extensions: ["csv", "json"] },
          { name: "CSV Files", extensions: ["csv"] },
          { name: "JSON Files", extensions: ["json"] },
        ],
      });

      if (selected && typeof selected === "string") {
        setFilePath(selected);
        const ext = selected.split(".").pop()?.toLowerCase();
        const type = ext === "json" ? "json" : "csv";
        setFileType(type);
        setError("");

        // Fetch headers/keys from file to configure mapping
        if (type === "csv") {
          const headers = await getCsvHeaders(selected);
          setFileHeaders(headers);
          autoMap(headers);
        } else {
          const keys = await getJsonKeys(selected);
          setFileHeaders(keys);
          autoMap(keys);
        }
      }
    } catch (e) {
      setError(`${t("failedReadFileHeaders")}: ${e}`);
    }
  };

  const handleParseDirectContent = async (content: string, type: "csv" | "json") => {
    if (!content.trim()) {
      setFileHeaders([]);
      return;
    }
    try {
      setError("");
      let headers: string[] = [];
      if (type === "csv") {
        headers = await getCsvHeadersFromString(content);
      } else {
        headers = await getJsonKeysFromString(content);
      }
      setFileHeaders(headers);
      autoMap(headers);
    } catch (e) {
      setError(`${t("failedParseDataHeaders")}: ${e}`);
    }
  };

  // Auto-map matching names (case-insensitive)
  const autoMap = (headers: string[]) => {
    setMappings((prev) => {
      const next = { ...prev };
      dbColumns.forEach((col) => {
        const match = headers.find((h) => h.toLowerCase() === col.name.toLowerCase());
        if (match) {
          next[col.name] = match;
        }
      });
      return next;
    });
  };

  const handleMapChange = (dbCol: string, fileCol: string) => {
    setMappings((prev) => ({ ...prev, [dbCol]: fileCol }));
  };

  const handleImport = async () => {
    if (importSource === "file" && !filePath) return;
    if (importSource === "direct" && !directContent.trim()) return;

    setImporting(true);
    setError("");

    // Filter out columns with no mapping configured
    const activeMappings: Record<string, string> = {};
    Object.keys(mappings).forEach((k) => {
      if (mappings[k]) {
        activeMappings[k] = mappings[k];
      }
    });

    if (Object.keys(activeMappings).length === 0) {
      setError(t("toastMapAtLeastOne"));
      setImporting(false);
      return;
    }

    try {
      if (database && engine) {
        await ensureMongoDb({ connId, engine, database });
      }
      if (importSource === "file") {
        if (fileType === "csv") {
          await importCsvData(connId, table, filePath, activeMappings, database);
        } else {
          await importJsonData(connId, table, filePath, activeMappings, database);
        }
      } else {
        if (fileType === "csv") {
          await importRawCsvData(connId, table, directContent, activeMappings, database);
        } else {
          await importRawJsonData(connId, table, directContent, activeMappings, database);
        }
      }

      toast(t("toastImportSuccess"), "success");
      onSuccess();
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setImporting(false);
    }
  };

  const stepIndex = STEPS.indexOf(step);
  const hasSource = importSource === "file" ? Boolean(filePath) : Boolean(directContent.trim());
  const mappedEntries = dbColumns.filter((c) => mappings[c.name]).map((c) => [c.name, mappings[c.name]] as const);
  const unmappedCount = dbColumns.length - mappedEntries.length;

  const nextReason =
    step === "source"
      ? !hasSource ? t(importSource === "file" ? "importNeedFile" : "importNeedContent")
        : fileHeaders.length === 0 ? t("importNeedHeaders") : undefined
      : step === "mapping" && mappedEntries.length === 0 ? t("toastMapAtLeastOne") : undefined;

  const resetSource = (next: ImportSource) => {
    setImportSource(next);
    setError("");
    setFileHeaders([]);
    if (next === "file") setFilePath("");
    else void handleParseDirectContent(directContent, fileType);
  };

  const changeFileType = (next: ImportFileType) => {
    setFileType(next);
    void handleParseDirectContent(directContent, next);
  };

  const stepLabels: Record<Step, string> = {
    source: t("importStepSource"),
    mapping: t("importStepMapping"),
    confirm: t("importStepConfirm"),
  };

  return (
    <Modal
      title={`${t("importTitle")} "${table}"`}
      icon="upload"
      size="md"
      minWidth={380}
      minHeight={400}
      onClose={onClose}
      footerStart={
        stepIndex > 0 ? (
          <Button variant="borderless" disabled={importing} onClick={() => setStep(STEPS[stepIndex - 1])}>{t("importBack")}</Button>
        ) : undefined
      }
      footer={
        <>
          <Button onClick={onClose} disabled={importing}>{t("cancelButton")}</Button>
          {step === "confirm" ? (
            <Button variant="primary" icon="check" loading={importing} onClick={handleImport}>
              {importing ? t("importingBtn") : t("startImportBtn")}
            </Button>
          ) : (
            <Button
              variant="primary"
              iconEnd="chevron-right"
              disabled={nextReason != null}
              disabledReason={nextReason}
              onClick={() => setStep(STEPS[stepIndex + 1])}
            >
              {t("importNext")}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Tabs
          label={t("importTitle")}
          value={step}
          onChange={(v) => {
            const target = STEPS.indexOf(v as Step);
            if (target <= stepIndex) setStep(v as Step);
          }}
          items={STEPS.map((s, i) => ({ value: s, label: `${i + 1}. ${stepLabels[s]}` }))}
        />
        {error && <Alert tone="destructive" details={error} onDismiss={() => setError("")}>{t("importFailedTitle")}</Alert>}

        {step === "source" && (
          <ImportSourceStep
            source={importSource}
            fileType={fileType}
            filePath={filePath}
            content={directContent}
            headerCount={fileHeaders.length}
            isBusy={importing}
            onSourceChange={resetSource}
            onFileTypeChange={changeFileType}
            onContentChange={setDirectContent}
            onContentBlur={() => void handleParseDirectContent(directContent, fileType)}
            onSelectFile={() => void handleSelectFile()}
          />
        )}

        {step === "mapping" &&
          (loadingSchema ? (
            <Skeleton height={160} />
          ) : (
            <ImportMappingStep dbColumns={dbColumns} fileHeaders={fileHeaders} mappings={mappings} onChange={handleMapChange} />
          ))}

        {step === "confirm" && (
          <div className="flex flex-col gap-3">
            <p className="ed-t-body m-0">
              {t("importConfirmSummary").replace("{count}", String(mappedEntries.length)).replace("{table}", table)}
            </p>
            <div className="max-h-[240px] overflow-auto rounded-[var(--radius-surface-compact)] border border-[var(--separator)]">
              {mappedEntries.map(([col, header]) => (
                <div key={col} className="ed-t-body flex items-center gap-2 border-b border-[var(--separator)] px-3 py-1.5 last:border-b-0">
                  <span className="font-mono">{col}</span>
                  <span aria-hidden className="text-[var(--text-tertiary)]">←</span>
                  <span className="truncate font-mono text-[var(--text-secondary)]">{header}</span>
                </div>
              ))}
            </div>
            {unmappedCount > 0 && <Alert tone="info" compact>{t("importUnmappedNote").replace("{count}", String(unmappedCount))}</Alert>}
          </div>
        )}
      </div>
    </Modal>
  );
}
