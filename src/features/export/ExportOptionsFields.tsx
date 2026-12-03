import { useState } from "react";
import { BrandIcon, Button, Checkbox, FormField, SegmentedControl, Select, type BrandIconName } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { TranslationKey } from "../../lib/i18n/mapping";
import type { CsvDelimiter, ExportFormat, ExportOptions } from "./types";

interface Props {
  options: ExportOptions;
  onChange: (next: ExportOptions) => void;
  /** SQL (INSERT) output is only offered for SQL engines. */
  supportsSql: boolean;
}

const FORMATS: { value: ExportFormat; label: TranslationKey; icon: BrandIconName }[] = [
  { value: "csv", label: "exportFormatCsv", icon: "format-csv" },
  { value: "json", label: "exportFormatJson", icon: "format-json" },
  { value: "jsonl", label: "exportFormatJsonl", icon: "format-text" },
  { value: "sql", label: "exportFormatSql", icon: "format-sql" },
];

const DELIMITERS: { value: CsvDelimiter; label: TranslationKey }[] = [
  { value: ",", label: "exportDelimiterComma" },
  { value: ";", label: "exportDelimiterSemicolon" },
  { value: "\t", label: "exportDelimiterTab" },
  { value: "|", label: "exportDelimiterPipe" },
];

/** Right column of Export: format, CSV delimiter and a collapsed advanced section. */
export function ExportOptionsFields({ options, onChange, supportsSql }: Props) {
  const { t } = useTranslation();
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const update = (patch: Partial<ExportOptions>) => onChange({ ...options, ...patch });
  const isCsv = options.format === "csv";

  return (
    <div className="flex flex-col gap-3">
      <FormField label={t("exportFormatLabel")}>
        <SegmentedControl
          size="sm"
          fullWidth
          label={t("exportFormatLabel")}
          value={options.format}
          onChange={(v) => update({ format: v as ExportFormat })}
          options={FORMATS.filter((f) => supportsSql || f.value !== "sql").map((f) => ({ value: f.value, label: t(f.label), icon: <BrandIcon name={f.icon} /> }))}
        />
      </FormField>
      {isCsv && (
        <FormField label={t("exportDelimiterLabel")}>
          <Select
            value={options.delimiter}
            onChange={(e) => update({ delimiter: e.target.value as CsvDelimiter })}
            options={DELIMITERS.map((d) => ({ value: d.value, label: t(d.label) }))}
          />
        </FormField>
      )}
      {isCsv && (
        <div className="flex flex-col gap-2">
          <Button
            size="sm"
            variant="borderless"
            className="self-start !pl-0"
            iconEnd={isAdvancedOpen ? "chevron-down" : "chevron-right"}
            aria-expanded={isAdvancedOpen}
            onClick={() => setIsAdvancedOpen((v) => !v)}
          >
            {t("exportAdvanced")}
          </Button>
          {isAdvancedOpen && (
            <>
              <Checkbox
                checked={options.includeHeader}
                onChange={(e) => update({ includeHeader: e.target.checked })}
                label={t("exportIncludeHeader")}
              />
              <Checkbox
                checked={options.utf8Bom}
                onChange={(e) => update({ utf8Bom: e.target.checked })}
                label={t("exportUtf8Bom")}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
