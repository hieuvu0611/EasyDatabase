import { useState, useMemo } from "react";
import { X, AlertTriangle, CheckCircle2, Copy, Check, FileCode, List } from "lucide-react";
import { Button } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { useToast } from "../../shared/ui/Toast";
import { useSafeTimeout } from "../../hooks/useSafeTimeout";

export interface StagedDiffItem {
  id: string;
  type: "insert" | "update" | "delete";
  primaryKeyColumn?: string;
  primaryKeyValue?: any;
  changes?: Record<string, { oldValue: any; newValue: any }>;
  fullRow?: Record<string, any>;
}

export interface BatchValidationResult {
  isValid: boolean;
  canCommit: boolean;
  errors: string[];
  warnings: string[];
  summary: {
    inserts: number;
    updates: number;
    deletes: number;
    total: number;
  };
}

export function validateBatchMutations(
  diffs: StagedDiffItem[],
  hasPrimaryKey: boolean,
  tableName: string
): BatchValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let inserts = 0;
  let updates = 0;
  let deletes = 0;

  if (!hasPrimaryKey) {
    errors.push(`Table "${tableName}" does not have a primary key. In-place updates and deletions are unsafe.`);
  }

  for (const diff of diffs) {
    if (diff.type === "insert") {
      inserts++;
      if (!diff.fullRow || Object.keys(diff.fullRow).length === 0) {
        errors.push(`Insert row (${diff.id}) has no column data.`);
      }
    } else if (diff.type === "update") {
      updates++;
      if (hasPrimaryKey && (diff.primaryKeyValue === undefined || diff.primaryKeyValue === null)) {
        errors.push(`Update item (${diff.id}) is missing a primary key value.`);
      }
      if (!diff.changes || Object.keys(diff.changes).length === 0) {
        warnings.push(`Update item (${diff.id}) has no modified columns.`);
      }
    } else if (diff.type === "delete") {
      deletes++;
      if (hasPrimaryKey && (diff.primaryKeyValue === undefined || diff.primaryKeyValue === null)) {
        errors.push(`Delete item (${diff.id}) is missing a primary key value.`);
      }
    }
  }

  const isValid = errors.length === 0;
  const canCommit = isValid && diffs.length > 0;

  return {
    isValid,
    canCommit,
    errors,
    warnings,
    summary: {
      inserts,
      updates,
      deletes,
      total: diffs.length,
    },
  };
}

function formatSqlVal(v: any): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return `'${String(v).replace(/'/g, "''")}'`;
}

export function generateScriptPreview(
  diffs: StagedDiffItem[],
  dbType: string,
  tableName: string
): string {
  const isMongo = dbType === "mongodb";
  const statements: string[] = [];

  for (const diff of diffs) {
    if (isMongo) {
      if (diff.type === "insert") {
        statements.push(`db.${tableName}.insertOne(${JSON.stringify(diff.fullRow || {})});`);
      } else if (diff.type === "update") {
        const updateDoc: Record<string, any> = {};
        if (diff.changes) {
          for (const [col, val] of Object.entries(diff.changes)) {
            updateDoc[col] = val.newValue;
          }
        }
        const filter = { [diff.primaryKeyColumn || "_id"]: diff.primaryKeyValue };
        statements.push(`db.${tableName}.updateOne(${JSON.stringify(filter)}, { $set: ${JSON.stringify(updateDoc)} });`);
      } else if (diff.type === "delete") {
        const filter = { [diff.primaryKeyColumn || "_id"]: diff.primaryKeyValue };
        statements.push(`db.${tableName}.deleteOne(${JSON.stringify(filter)});`);
      }
    } else {
      if (diff.type === "insert") {
        const cols = Object.keys(diff.fullRow || {});
        const vals = cols.map((c) => formatSqlVal(diff.fullRow?.[c]));
        statements.push(`INSERT INTO "${tableName}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${vals.join(", ")});`);
      } else if (diff.type === "update") {
        const sets: string[] = [];
        if (diff.changes) {
          for (const [col, val] of Object.entries(diff.changes)) {
            sets.push(`"${col}" = ${formatSqlVal(val.newValue)}`);
          }
        }
        const pkCol = diff.primaryKeyColumn || "id";
        statements.push(`UPDATE "${tableName}" SET ${sets.join(", ")} WHERE "${pkCol}" = ${formatSqlVal(diff.primaryKeyValue)};`);
      } else if (diff.type === "delete") {
        const pkCol = diff.primaryKeyColumn || "id";
        statements.push(`DELETE FROM "${tableName}" WHERE "${pkCol}" = ${formatSqlVal(diff.primaryKeyValue)};`);
      }
    }
  }

  return statements.join("\n");
}

export interface BatchMutationReviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  diffs: StagedDiffItem[];
  dbType: string;
  tableName: string;
  hasPrimaryKey: boolean;
}

export function BatchMutationReviewModal({
  isOpen,
  onClose,
  onConfirm,
  diffs,
  dbType,
  tableName,
  hasPrimaryKey,
}: BatchMutationReviewModalProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [viewMode, setViewMode] = useState<"diff" | "script">("diff");
  const [copied, setCopied] = useState(false);
  const scheduleTimeout = useSafeTimeout();
  const [committing, setCommitting] = useState(false);

  const validation = useMemo(
    () => validateBatchMutations(diffs, hasPrimaryKey, tableName),
    [diffs, hasPrimaryKey, tableName]
  );

  const scriptPreview = useMemo(
    () => generateScriptPreview(diffs, dbType, tableName),
    [diffs, dbType, tableName]
  );

  if (!isOpen) return null;

  const handleCopyScript = () => {
    navigator.clipboard.writeText(scriptPreview);
    setCopied(true);
    toast(t("copiedScriptSuccess"), "success");
    scheduleTimeout(() => setCopied(false), 2000);
  };

  const handleApply = async () => {
    if (!validation.canCommit) return;
    setCommitting(true);
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-[var(--l-overlay)] flex items-center justify-center z-50 p-4 anim-fade">
      <div
        className="bg-surface border border-border rounded-[var(--radius-lg)] shadow-2xl w-[640px] max-h-[85vh] flex flex-col resize overflow-hidden min-w-[420px] min-h-[340px]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border shrink-0">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={18} style={{ color: "var(--icon-green)" }} />
            <h2 className="font-semibold text-sm text-fg">
              {t("reviewBatchTitle")}
            </h2>
            <span className="text-xs px-2 py-0.5 rounded-full bg-elevated border border-border font-mono text-muted">
              {tableName}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-[var(--radius-md)] text-muted hover:text-fg hover:bg-hover transition-colors"
            aria-label={t("batchClose")}
          >
            <X size={18} />
          </button>
        </div>

        {/* View Toggle Bar & Summary */}
        <div className="flex items-center justify-between px-5 py-2 border-b border-border bg-elevated/40 text-xs text-muted shrink-0">
          <div className="flex items-center gap-3">
            {validation.summary.inserts > 0 && (
              <span className="text-ok font-medium">
                {t("batchInsertSummary").replace("{n}", String(validation.summary.inserts))}
              </span>
            )}
            {validation.summary.updates > 0 && (
              <span className="text-warn font-medium">
                {t("batchUpdateSummary").replace("{n}", String(validation.summary.updates))}
              </span>
            )}
            {validation.summary.deletes > 0 && (
              <span className="text-danger font-medium">
                {t("batchDeleteSummary").replace("{n}", String(validation.summary.deletes))}
              </span>
            )}
            <span>{t("batchTotalSummary").replace("{n}", String(validation.summary.total))}</span>
          </div>

          <div className="flex items-center gap-1 bg-surface border border-border rounded-[var(--radius-sm)] p-0.5">
            <button
              onClick={() => setViewMode("diff")}
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-xs transition-colors ${
                viewMode === "diff" ? "bg-accent/15 text-accent font-medium" : "text-muted hover:text-fg"
              }`}
            >
              <List size={14} style={{ color: "var(--icon-blue)" }} />
              <span>{t("viewDiff")}</span>
            </button>
            <button
              onClick={() => setViewMode("script")}
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-xs transition-colors ${
                viewMode === "script" ? "bg-accent/15 text-accent font-medium" : "text-muted hover:text-fg"
              }`}
            >
              <FileCode size={14} style={{ color: "var(--icon-teal)" }} />
              <span>{t("viewScript")}</span>
            </button>
          </div>
        </div>

        {/* Validation Errors & Warnings */}
        {validation.errors.length > 0 && (
          <div className="mx-5 mt-3 p-3 rounded-[var(--radius-md)] bg-danger/10 border border-danger/30 text-danger text-xs space-y-1">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle size={15} />
              <span>{t("batchCannotCommit")}</span>
            </div>
            {validation.errors.map((err, i) => (
              <p key={i} className="pl-5 text-xs text-danger/90">{err}</p>
            ))}
          </div>
        )}

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {viewMode === "script" ? (
            <div className="relative">
              <button
                onClick={handleCopyScript}
                className="absolute right-2 top-2 p-1.5 rounded-[var(--radius-sm)] bg-surface border border-border text-muted hover:text-fg transition-colors"
                title={t("batchCopyScript")}
              >
                {copied ? <Check size={14} className="text-ok" /> : <Copy size={14} style={{ color: "var(--icon-teal)" }} />}
              </button>
              <pre className="p-4 rounded-[var(--radius-md)] bg-elevated border border-border text-xs font-mono text-fg overflow-x-auto whitespace-pre leading-relaxed">
                {scriptPreview || t("batchNoChangesStaged")}
              </pre>
            </div>
          ) : (
            <div className="space-y-2">
              {diffs.map((diff, idx) => (
                <div
                  key={diff.id || idx}
                  className="p-3 rounded-[var(--radius-md)] border border-border bg-surface text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono text-[0.917rem] font-semibold ${
                        diff.type === "insert"
                          ? "bg-ok/10 text-ok border border-ok/30"
                          : diff.type === "update"
                          ? "bg-warn/10 text-warn border border-warn/30"
                          : "bg-danger/10 text-danger border border-danger/30"
                      }`}
                    >
                      {diff.type}
                    </span>
                    <span className="text-muted font-mono text-[0.917rem]">
                      {diff.primaryKeyColumn || "PK"}: {String(diff.primaryKeyValue ?? diff.id)}
                    </span>
                  </div>

                  {diff.changes && Object.keys(diff.changes).length > 0 && (
                    <div className="border-t border-border/50 pt-1.5 space-y-1">
                      {Object.entries(diff.changes).map(([col, vals]) => (
                        <div key={col} className="flex items-center gap-2 text-xs font-mono">
                          <span className="text-muted w-28 truncate">{col}:</span>
                          <span className="text-danger/80 line-through truncate max-w-[120px]">
                            {String(vals.oldValue ?? "NULL")}
                          </span>
                          <span className="text-muted">→</span>
                          <span className="text-ok font-medium truncate max-w-[150px]">
                            {String(vals.newValue ?? "NULL")}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {diff.type === "insert" && diff.fullRow && (
                    <div className="text-muted font-mono text-[0.917rem] truncate">
                      {JSON.stringify(diff.fullRow)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-border bg-elevated/20 shrink-0">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("cancelButton")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleApply}
            disabled={!validation.canCommit || committing}
          >
            {committing ? t("batchApplying") : t("applyChangesBtn")}
          </Button>
        </div>
      </div>
    </div>
  );
}
