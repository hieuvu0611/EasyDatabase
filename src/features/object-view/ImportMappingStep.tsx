import { KeyBadge, Select } from "../../shared/ds";
import type { ColumnInfo } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";

interface Props {
  dbColumns: ColumnInfo[];
  fileHeaders: string[];
  mappings: Record<string, string>;
  onChange: (dbColumn: string, fileHeader: string) => void;
}

const GRID = "grid grid-cols-[minmax(120px,1fr)_minmax(160px,1.2fr)] items-center gap-3 px-3";

/** Step 2: map each table column to a field of the source (or skip it). */
export function ImportMappingStep({ dbColumns, fileHeaders, mappings, onChange }: Props) {
  const { t } = useTranslation();
  const options = [{ value: "", label: t("skipColumnOption") }, ...fileHeaders.map((h) => ({ value: h, label: h }))];
  return (
    <div className="max-h-[320px] overflow-auto rounded-[var(--radius-surface-compact)] border border-[var(--separator)]">
      <div className={`${GRID} ed-t-caption sticky top-0 z-[var(--z-canvas-overlay)] bg-[var(--surface-secondary)] py-2 text-[var(--text-secondary)]`}>
        <div>{t("dbColumnHeader")}</div>
        <div>{t("sourceFileColHeader")}</div>
      </div>
      {dbColumns.map((col) => (
        <div key={col.name} className={`${GRID} ed-t-body border-t border-[var(--separator)] py-1.5`}>
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono" title={col.name}>{col.name}</span>
            {col.is_pk && <KeyBadge kind="PK" />}
          </div>
          <Select
            size="sm"
            aria-label={`${t("sourceFileColHeader")}: ${col.name}`}
            value={mappings[col.name] || ""}
            onChange={(e) => onChange(col.name, e.target.value)}
            options={options}
          />
        </div>
      ))}
    </div>
  );
}
