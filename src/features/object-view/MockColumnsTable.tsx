import type { ForeignKeyInfo } from "../../shared/types";
import { Badge, Checkbox, Input, KeyBadge, Select } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

export interface MockColumnState {
  name: string;
  data_type: string;
  nullable: boolean;
  is_pk: boolean;
  is_fk: boolean;
  fk_info?: ForeignKeyInfo;
  generator_type: string;
  min_value?: number;
  max_value?: number;
  custom_list_str?: string;
  null_percentage: number;
  unique: boolean;
  date_range?: string;
  text_sequence?: boolean;
  list_sequential?: boolean;
}

interface Props {
  columns: MockColumnState[];
  onChange: (name: string, patch: Partial<MockColumnState>) => void;
}

const GRID = "grid grid-cols-[minmax(116px,1.15fr)_minmax(126px,1.15fr)_minmax(140px,1.2fr)_64px_56px_minmax(170px,1.4fr)] items-center gap-3 px-3";

const toNumber = (raw: string) => parseFloat(raw) || 0;
const toPercent = (raw: string) => Math.min(100, Math.max(0, parseInt(raw) || 0));

/** Per-column generator configuration: sticky header, ds Select generators, read-only FK references. */
export function MockColumnsTable({ columns, onChange }: Props) {
  const { t } = useTranslation();
  const generators = [
    { value: "default", label: t("mockDataGeneratorAuto") },
    { value: "name", label: t("mockDataGeneratorName") },
    { value: "email", label: t("mockDataGeneratorEmail") },
    { value: "phone", label: t("mockDataGeneratorPhone") },
    { value: "address", label: t("mockDataGeneratorAddress") },
    { value: "uuid", label: t("mockDataGeneratorUuid") },
    { value: "timestamp", label: t("mockDataGeneratorTimestamp") },
    { value: "boolean", label: t("mockDataGeneratorBoolean") },
    { value: "number", label: t("mockDataGeneratorNumber") },
    { value: "lorem", label: t("mockDataGeneratorLorem") },
    { value: "custom_range", label: t("mockDataGeneratorRange") },
    { value: "custom_list", label: t("mockDataGeneratorList") },
    { value: "json", label: t("mockDataGeneratorJson") },
    { value: "image_url", label: t("mockDataGeneratorImageUrl") },
    { value: "username", label: t("mockDataGeneratorUsername") },
    { value: "ip_address", label: t("mockDataGeneratorIp") },
    { value: "password", label: t("mockDataGeneratorPassword") },
  ];

  const renderParams = (col: MockColumnState) => {
    const gen = col.generator_type;
    if (gen === "number" || gen === "custom_range") {
      return (
        <div className="flex min-w-0 items-center gap-2">
          <Input
            size="sm"
            type="number"
            className="flex-1 min-w-0"
            aria-label={t("mockDataMinPlaceholder")}
            placeholder={t("mockDataMinPlaceholder")}
            value={col.min_value ?? ""}
            onChange={(e) => onChange(col.name, { min_value: toNumber(e.target.value) })}
          />
          <span aria-hidden>-</span>
          <Input
            size="sm"
            type="number"
            className="flex-1 min-w-0"
            aria-label={t("mockDataMaxPlaceholder")}
            placeholder={t("mockDataMaxPlaceholder")}
            value={col.max_value ?? ""}
            onChange={(e) => onChange(col.name, { max_value: toNumber(e.target.value) })}
          />
        </div>
      );
    }
    if (gen === "custom_list") {
      return (
        <div className="flex flex-col gap-1">
          <Input
            size="sm"
            aria-label={t("mockDataListPlaceholder")}
            placeholder={t("mockDataListPlaceholder")}
            value={col.custom_list_str ?? ""}
            onChange={(e) => onChange(col.name, { custom_list_str: e.target.value })}
          />
          <Checkbox
            checked={Boolean(col.list_sequential)}
            onChange={(e) => onChange(col.name, { list_sequential: e.target.checked })}
            label={t("mockDataListSeqCheck")}
          />
        </div>
      );
    }
    if (gen === "timestamp") {
      return (
        <Select
          size="sm"
          aria-label={t("mockDataParamsHeader")}
          value={col.date_range ?? "past"}
          onChange={(e) => onChange(col.name, { date_range: e.target.value })}
          options={[
            { value: "past", label: t("mockDataDateRangePast") },
            { value: "future", label: t("mockDataDateRangeFuture") },
          ]}
        />
      );
    }
    if (col.is_fk) return null;
    if (gen === "boolean" || gen === "json") return <span className="ed-t-caption text-[var(--text-tertiary)]">{t("mockDataNone")}</span>;
    return (
      <Checkbox
        checked={Boolean(col.text_sequence)}
        onChange={(e) => onChange(col.name, { text_sequence: e.target.checked })}
        label={t("mockDataTextSeqCheck")}
      />
    );
  };

  return (
    <div className="flex min-h-[180px] flex-1 flex-col overflow-hidden rounded-[var(--radius-surface-compact)] border border-[var(--separator)]">
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="min-w-[720px] pr-1">
          <div className={`${GRID} ed-t-caption sticky top-0 z-[var(--z-canvas-overlay)] bg-[var(--surface-secondary)] py-2 text-[var(--text-secondary)]`}>
            <div>{t("mockDataColumnHeader")}</div>
            <div>{t("mockDataTypeHeader")}</div>
            <div>{t("mockDataGeneratorHeader")}</div>
            <div className="text-center">{t("mockDataNullHeader")}</div>
            <div className="text-center">{t("mockDataUniqueHeader")}</div>
            <div>{t("mockDataParamsHeader")}</div>
          </div>
          {columns.map((col) => {
            const isLocked = col.is_pk || col.is_fk;
            return (
              <div key={col.name} className={`${GRID} ed-t-body border-t border-[var(--separator)] py-2`}>
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-mono" title={col.name}>{col.name}</span>
                  {col.is_pk && <KeyBadge kind="PK" />}
                  {col.is_fk && <KeyBadge kind="FK" />}
                </div>
                <div className="truncate font-mono text-[var(--text-secondary)]" title={col.data_type}>{col.data_type}</div>
                <div className="min-w-0">
                  {col.is_fk ? (
                    <Badge size="xs" mono title={`${col.fk_info?.referenced_table}.${col.fk_info?.referenced_columns}`}>
                      {`→ ${col.fk_info?.referenced_table}.${col.fk_info?.referenced_columns}`}
                    </Badge>
                  ) : (
                    <Select
                      size="sm"
                      aria-label={`${t("mockDataGeneratorHeader")}: ${col.name}`}
                      value={col.generator_type}
                      onChange={(e) => onChange(col.name, { generator_type: e.target.value })}
                      options={generators}
                    />
                  )}
                </div>
                <div className="flex justify-center min-w-0">
                  <Input
                    size="sm"
                    type="number"
                    min={0}
                    max={100}
                    className="w-full min-w-0 [&_input]:text-center"
                    aria-label={`${t("mockDataNullHeader")}: ${col.name}`}
                    disabled={isLocked || !col.nullable}
                    value={col.null_percentage}
                    onChange={(e) => onChange(col.name, { null_percentage: toPercent(e.target.value) })}
                  />
                </div>
                <div className="flex justify-center">
                  <Checkbox
                    aria-label={`${t("mockDataUniqueHeader")}: ${col.name}`}
                    disabled={isLocked}
                    checked={col.unique}
                    onChange={(e) => onChange(col.name, { unique: e.target.checked })}
                  />
                </div>
                <div className="min-w-0">{renderParams(col)}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
