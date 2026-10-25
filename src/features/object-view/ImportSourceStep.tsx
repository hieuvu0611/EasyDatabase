import { Badge, Button, FormField, Input, SegmentedControl, Textarea } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

export type ImportSource = "file" | "direct";
export type ImportFileType = "csv" | "json";

interface Props {
  source: ImportSource;
  fileType: ImportFileType;
  filePath: string;
  content: string;
  headerCount: number;
  isBusy: boolean;
  onSourceChange: (next: ImportSource) => void;
  onFileTypeChange: (next: ImportFileType) => void;
  onContentChange: (next: string) => void;
  onContentBlur: () => void;
  onSelectFile: () => void;
}

const CSV_SAMPLE = "id,name,email\n1,John,john@example.com\n2,Jane,jane@example.com";
const JSON_SAMPLE = '[\n  { "id": 1, "name": "John", "email": "john@example.com" }\n]';

/** Step 1: choose a file or paste data; shows the detected format and how many fields were found. */
export function ImportSourceStep(p: Props) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl
        size="sm"
        fullWidth
        label={t("importTitle")}
        value={p.source}
        onChange={(v) => p.onSourceChange(v as ImportSource)}
        options={[
          { value: "file", label: t("importTabFile"), icon: "upload" },
          { value: "direct", label: t("importTabDirect"), icon: "pencil" },
        ]}
      />
      {p.source === "file" ? (
        <FormField label={t("sourceFileLabel")} required>
          <Input
            readOnly
            mono
            value={p.filePath}
            placeholder={t("clickSelectFilePlaceholder")}
            trailing={<Button size="sm" variant="borderless" icon="upload" disabled={p.isBusy} onClick={p.onSelectFile}>{t("selectFileBtn")}</Button>}
          />
        </FormField>
      ) : (
        <>
          <FormField label={t("formatLabel")}>
            <SegmentedControl
              size="sm"
              label={t("formatLabel")}
              value={p.fileType}
              onChange={(v) => p.onFileTypeChange(v as ImportFileType)}
              options={[{ value: "csv", label: "CSV" }, { value: "json", label: "JSON" }]}
            />
          </FormField>
          <FormField label={t("dataContentLabel")} required>
            <Textarea
              mono
              rows={8}
              value={p.content}
              onChange={(e) => p.onContentChange(e.target.value)}
              onBlur={p.onContentBlur}
              placeholder={p.fileType === "csv" ? CSV_SAMPLE : JSON_SAMPLE}
            />
          </FormField>
        </>
      )}
      {p.headerCount > 0 && (
        <div className="flex items-center gap-2">
          {p.source === "file" && <Badge size="xs" tone="neutral">{`${t("detectedFormatText")}: ${p.fileType.toUpperCase()}`}</Badge>}
          <Badge size="xs" tone="success">{t("importFieldsFound").replace("{count}", String(p.headerCount))}</Badge>
        </div>
      )}
    </div>
  );
}
