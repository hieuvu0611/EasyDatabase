import { useState, useEffect, useCallback, useRef, useMemo, useContext, memo } from "react";
import { Maximize2, Link2, Copy, Check } from "lucide-react";
import { IconButton, Input, Select, Textarea } from "../../shared/ds";
import { CellExpandModal } from "../../shared/ui/CellExpandModal";
import { useShallow } from "zustand/react/shallow";
import { DataGridObjectIdContext, useDataGridStore, type DirtyCell, type DataGridState } from "./dataGridStore";
import { useSafeTimeout } from "../../hooks/useSafeTimeout";
import { useTranslation } from "../../hooks/useTranslation";
import { CELL_CONTENT_HEIGHT_CLASS } from "./gridLayout";
import {
  rebuildExtendedJsonScalar,
  unwrapExtendedJsonScalar,
} from "../../shared/bsonExtendedJson";

const MAX_CELL_LEN = 80;
/** Significant digits a JS number (IEEE double) always round-trips exactly. */
const MAX_EXACT_DIGITS = 15;
const MIN_NORMAL_NUMBER = 2.2250738585072014e-308;

/**
 * True when `text` can become a JS number without changing the stored value. Otherwise it
 * stays text and the driver parses it: `Infinity` would serialize to `null`, and a
 * 20-digit numeric would be rounded.
 */
function isLosslessNumber(text: string): boolean {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return false;
  const n = Number(text);
  if (!Number.isFinite(n)) return false;
  const mantissa = text.replace(/e.*$/i, "");
  const digits = mantissa.replace(/\D/g, "").replace(/^0+/, "");
  // Subnormal numbers can round even with one significant digit, or underflow to zero.
  if (digits && Math.abs(n) < MIN_NORMAL_NUMBER) return false;
  return digits.length <= MAX_EXACT_DIGITS;
}

interface DataGridCellProps {
  column: string;
  rowIndex: number;
  value: unknown;
  isPrimaryKey?: boolean;
  canEdit?: boolean;
  isForeignKey?: boolean;
  foreignKeyOptions?: { value: string; label: string }[];
  dataType?: string;
  onSave?: (edit: DirtyCell) => void;
  onFkClick?: (column: string, value: unknown) => void;
}

/**
 * Renders a single cell with view/edit mode support.
 * - View mode: displays truncated value with expand button for long content
 * - Edit mode: shows input/select on double-click
 * - Enter saves, Escape cancels
 */
export const DataGridCell = memo(function DataGridCell({
  column,
  rowIndex,
  value,
  isPrimaryKey = false,
  canEdit = true,
  isForeignKey = false,
  foreignKeyOptions = [],
  dataType = "text",
  onSave,
  onFkClick,
}: DataGridCellProps) {
  const [editValue, setEditValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showExpandModal, setShowExpandModal] = useState(false);
  const [copied, setCopied] = useState(false);
  // The copy button is mounted only while hovered: rendering one per cell was most of the grid's DOM.
  const [isHovered, setIsHovered] = useState(false);
  const scheduleTimeout = useSafeTimeout();
  const { t } = useTranslation();
  const objectId = useContext(DataGridObjectIdContext);

  // One store subscription per cell (not one per field): cells mount by the hundred on every
  // horizontal scroll step, so each extra subscription is paid ~700 times per commit.
  const { isEditing, dirtyValue, stagedRow, rowsOffset, startEditing, stopEditing, updateDirtyValue, updateStagedRow } =
    useDataGridStore(
      useShallow((s: DataGridState) => ({
        isEditing: s.editingCell?.rowIndex === rowIndex && s.editingCell?.column === column,
        dirtyValue: s.dirtyCells.get(`${rowIndex}:${column}`)?.newValue,
        stagedRow: rowIndex >= s.rowsOffset ? s.stagedInsertions[rowIndex - s.rowsOffset] : undefined,
        rowsOffset: s.rowsOffset,
        startEditing: s.startEditing,
        stopEditing: s.stopEditing,
        updateDirtyValue: s.updateDirtyValue,
        updateStagedRow: s.updateStagedRow,
      }))
    );

  const hasDirty = dirtyValue !== undefined;
  const currentValue = hasDirty
    ? dirtyValue
    : stagedRow && column in stagedRow
    ? stagedRow[column]
    : value;
  const currentExtScalar = useMemo(
    () => unwrapExtendedJsonScalar(currentValue),
    [currentValue]
  );

  const handleCopyCell = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const textToCopy =
        currentValue === null || currentValue === undefined
          ? "NULL"
          : currentExtScalar
          ? currentExtScalar.displayValue
          : typeof currentValue === "object"
          ? JSON.stringify(currentValue, null, 2)
          : String(currentValue);

      navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      scheduleTimeout(() => setCopied(false), 1500);
    },
    [currentValue, currentExtScalar, scheduleTimeout]
  );

  const cancellingRef = useRef(false);
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearBlurTimeout = useCallback(() => {
    if (blurTimeoutRef.current !== null) {
      clearTimeout(blurTimeoutRef.current);
      blurTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearBlurTimeout();
  }, [clearBlurTimeout]);

  // Reset edit value when starting to edit
  useEffect(() => {
    if (isEditing) {
      clearBlurTimeout();
      cancellingRef.current = false;
      setEditValue(
        currentValue === null || currentValue === undefined
          ? ""
          : currentExtScalar
          ? currentExtScalar.editValue
          : typeof currentValue === "object"
          ? JSON.stringify(currentValue)
          : String(currentValue)
      );
      setError(null);
    }
  }, [isEditing, currentValue, currentExtScalar, clearBlurTimeout]);

  const validateValue = useCallback((_val: string): string | null => {
    // Allow empty string "" so users can clear nullable columns to NULL
    return null;
  }, []);

  const commitValue = useCallback((newValue: unknown) => {
    if (rowIndex >= rowsOffset) {
      updateStagedRow(rowIndex - rowsOffset, column, newValue);
    } else {
      updateDirtyValue(rowIndex, column, value, newValue);
    }

    if (onSave) {
      onSave({ rowIndex, column, originalValue: value, newValue });
    }
  }, [rowIndex, column, value, onSave, updateDirtyValue, rowsOffset, updateStagedRow]);

  const handleSave = useCallback(() => {
    clearBlurTimeout();
    const validationError = validateValue(editValue);
    if (validationError) {
      setError(validationError);
      return;
    }

    cancellingRef.current = true;
    const origExtScalar = unwrapExtendedJsonScalar(value);
    if (origExtScalar) {
      const rebuilt =
        editValue === "NULL" || editValue === ""
          ? null
          : rebuildExtendedJsonScalar(value, editValue);
      const isChanged =
        hasDirty ||
        rowIndex >= rowsOffset ||
        JSON.stringify(rebuilt) !== JSON.stringify(value);
      if (isChanged) {
        commitValue(rebuilt);
      }
      stopEditing();
      return;
    }

    const lowerType = (dataType || "").toLowerCase();
    const isUntyped = lowerType === "" || lowerType === "mixed" || lowerType === "any";
    const isNumericType =
      isUntyped ||
      /int|serial|numeric|decimal|float|double|real|number/.test(lowerType);
    const isBooleanType = isUntyped || /bool/.test(lowerType);
    const isJsonType = isUntyped || /json|object|array|bson|map/.test(lowerType);
    const isTextType =
      /text|varchar|char|bpchar|name|string|citext/.test(lowerType) &&
      !/uuid|date|time|json|int|serial|numeric|decimal|float|double|real|number|bool/.test(lowerType);

    let newValue: unknown =
      editValue === "NULL"
        ? null
        : editValue === ""
        ? isTextType
          ? ""
          : null
        : editValue;
    if (typeof newValue === "string" && newValue.trim() !== "") {
      const trimmed = newValue.trim();
      if (isJsonType && ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]")))) {
        try {
          newValue = JSON.parse(trimmed);
        } catch {
          // Keep as string if parsing fails
        }
      } else if (isBooleanType && (trimmed === "true" || trimmed === "false")) {
        newValue = trimmed === "true";
      } else if (isNumericType && isLosslessNumber(trimmed)) {
        newValue = Number(trimmed);
      }
    }

    const isChanged =
      hasDirty ||
      rowIndex >= rowsOffset ||
      (newValue === null) !== (value === null) ||
      String(newValue ?? "") !== String(value ?? "");
    if (isChanged) {
      commitValue(newValue);
    }
    stopEditing();
  }, [editValue, dataType, commitValue, stopEditing, validateValue, clearBlurTimeout, hasDirty, rowIndex, rowsOffset, value]);

  const handleCancel = useCallback(() => {
    clearBlurTimeout();
    cancellingRef.current = true;
    setEditValue(
      currentValue === null || currentValue === undefined
        ? ""
        : currentExtScalar
        ? currentExtScalar.editValue
        : typeof currentValue === "object"
        ? JSON.stringify(currentValue)
        : String(currentValue)
    );
    setError(null);
    stopEditing();
  }, [currentValue, currentExtScalar, stopEditing, clearBlurTimeout]);

  const isLongText = editValue.length > 50 || editValue.includes("\n");

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        if (isLongText && e.shiftKey) {
          return;
        }
        e.preventDefault();
        handleSave();
      } else if (e.key === "Escape") {
        e.preventDefault();
        handleCancel();
      }
    },
    [handleSave, handleCancel, isLongText]
  );

  const handleDoubleClick = useCallback(() => {
    clearBlurTimeout();
    if (!isPrimaryKey && canEdit) {
      startEditing(rowIndex, column);
    } else {
      setShowExpandModal(true);
    }
  }, [isPrimaryKey, canEdit, rowIndex, column, startEditing, clearBlurTimeout]);

  const handleBlur = useCallback(() => {
    clearBlurTimeout();
    // Delay to allow click events on buttons/selects to fire first
    blurTimeoutRef.current = setTimeout(() => {
      blurTimeoutRef.current = null;
      if (!cancellingRef.current && isEditing && !error) {
        handleSave();
      }
    }, 150);
  }, [isEditing, error, handleSave, clearBlurTimeout]);

  // Render edit mode
  if (isEditing) {
    return (
      <div className="w-full">
        {isForeignKey && foreignKeyOptions.length > 0 ? (
          <Select
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
            autoFocus
            invalid={Boolean(error)}
            options={[{ value: "", label: "-- null --" }, ...foreignKeyOptions]}
          />
        ) : editValue.length > 50 || editValue.includes("\n") ? (
          <Textarea
            value={editValue}
            onChange={(e) => {
              setEditValue(e.target.value);
              setError(null);
            }}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
            autoFocus
            rows={Math.min(Math.ceil(editValue.length / 40) + 1, 10)}
            invalid={Boolean(error)}
            placeholder={dataType.includes("int") || dataType.includes("float") ? "0" : t("cellEnterValuePlaceholder")}
          />
        ) : (
          <Input
            value={editValue}
            onChange={(e) => {
              setEditValue(e.target.value);
              setError(null);
            }}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
            autoFocus
            autoComplete="off"
            invalid={Boolean(error)}
            placeholder={dataType.includes("int") || dataType.includes("float") ? "0" : t("cellEnterValuePlaceholder")}
          />
        )}
        {error && <span className="text-xs text-danger mt-0.5 block">{error}</span>}
      </div>
    );
  }

  // Render view mode
  const renderDisplayValue = () => {
    const copyBtn = isHovered || copied ? (
      <IconButton
        onClick={handleCopyCell}
        tooltip={false}
        title={copied ? t("cellCopied") : isPrimaryKey ? t("cellCopyPrimaryKey") : t("cellCopyValue")}
        label={copied ? t("cellCopied") : isPrimaryKey ? t("cellCopyPrimaryKey") : t("cellCopyValue")}
        className={`!w-[18px] !h-[18px] !min-h-0 !p-0 shrink-0 ${
          copied ? "text-ok bg-ok/10" : "text-muted hover:text-fg"
        }`}
        icon={copied ? <Check size={14} className="text-ok" /> : <Copy size={14} style={{ color: "var(--icon-teal)" }} />}
      />
    ) : (
      // Same footprint as the button (14px icon + p-0.5) so truncation doesn't shift on hover.
      <span aria-hidden className="w-[18px] shrink-0" />
    );

    if (currentValue === null || currentValue === undefined) {
      return (
        <span className="flex items-center justify-between gap-1 min-w-0 w-full">
          <span className="text-faint/50 italic select-none font-sans">∅</span>
          {copyBtn}
        </span>
      );
    }

    const fkLink = isForeignKey && onFkClick && (
      <IconButton
        onClick={(e) => {
          e.stopPropagation();
          onFkClick(column, currentValue);
        }}
        tooltip={false}
        title={t("cellGoToReferencedRow")}
        label={t("cellGoToReferencedRow")}
        className="!w-[18px] !h-[18px] !min-h-0 !p-0 shrink-0 text-accent hover:text-accent-strong"
        icon={<Link2 size={14} />}
      />
    );

    if (typeof currentValue === "object" && currentValue !== null && !currentExtScalar) {
      const isArr = Array.isArray(currentValue);
      const count = isArr ? (currentValue as unknown[]).length : Object.keys(currentValue as object).length;
      const label = isArr ? `Array(${count})` : `Object(${count})`;
      return (
        <span className="flex items-center justify-between gap-1 min-w-0 w-full">
          <span className={`inline-flex items-center text-table leading-none font-mono px-2 py-0.5 max-h-full rounded border select-none ${
            isArr 
              ? "bg-accent/10 border-accent/25 text-accent-text"
              : "bg-hover border-border text-muted"
          }`}>
            {label}
          </span>
          <span className="flex items-center gap-0.5 shrink-0">
            {copyBtn}
            {fkLink}
            <IconButton
              onClick={(e) => {
                e.stopPropagation();
                setShowExpandModal(true);
              }}
              tooltip={false}
              title={t("cellExpandContent")}
              label={t("cellExpandContent")}
              className="!w-[18px] !h-[18px] !min-h-0 !p-0 shrink-0 text-muted hover:text-fg"
              icon={<Maximize2 size={14} style={{ color: "var(--icon-blue)" }} />}
            />
          </span>
        </span>
      );
    }

    const str = currentExtScalar ? currentExtScalar.displayValue : String(currentValue);
    const isLongContent = str.length > MAX_CELL_LEN;

    if (!isLongContent) {
      return (
        <span className="flex items-center justify-between gap-1 min-w-0 w-full">
          <span className="block truncate whitespace-nowrap">{str}</span>
          <span className="flex items-center gap-0.5 shrink-0">
            {copyBtn}
            {fkLink}
          </span>
        </span>
      );
    }

    return (
      <span className="flex items-center gap-1 min-w-0 flex-1 w-full justify-between">
        <span className="flex-1 truncate whitespace-nowrap min-w-0">{str.slice(0, MAX_CELL_LEN)}…</span>
        <span className="flex items-center gap-0.5 shrink-0">
          {copyBtn}
          {fkLink}
          <IconButton
            onClick={(e) => {
              e.stopPropagation();
              setShowExpandModal(true);
            }}
            tooltip={false}
            title={t("cellExpandContent")}
            label={t("cellExpandContent")}
            className="!w-[18px] !h-[18px] !min-h-0 !p-0 shrink-0 text-muted hover:text-fg"
            icon={<Maximize2 size={14} style={{ color: "var(--icon-blue)" }} />}
          />
        </span>
      </span>
    );
  };

  return (
    <>
      <div
        className={`w-full ${CELL_CONTENT_HEIGHT_CLASS} flex items-center cursor-text group/cell ${hasDirty ? "bg-accent/10" : ""}`}
        onDoubleClick={handleDoubleClick}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        title={
          isPrimaryKey
            ? t("cellPkReadonlyHint")
            : !canEdit
            ? t("gridUpdateNoPk")
            : t("cellDoubleClickEdit")
        }
      >
        {renderDisplayValue()}
      </div>
      {showExpandModal && (
        <CellExpandModal
          column={column}
          value={currentValue}
          objectId={objectId}
          onClose={() => setShowExpandModal(false)}
          onSave={isPrimaryKey || !canEdit ? undefined : commitValue}
        />
      )}
    </>
  );
});
