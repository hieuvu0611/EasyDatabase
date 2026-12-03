import { useState, useEffect } from "react";
import { Alert, Button, ConfirmDialog, EnvironmentBadge, Input, Modal, Select, Skeleton, Switch, type Env } from "../../shared/ds";
import { describeTable, listForeignKeys, generateMockData } from "./objectApi";
import { useToast } from "../../shared/ds";
import type { ColumnInfo, ForeignKeyInfo } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";
import { useConnectionStore } from "../connection/connectionStore";
import { MockColumnsTable, type MockColumnState } from "./MockColumnsTable";

interface Props {
  connId: string;
  table: string;
  database?: string;
  onClose: () => void;
  onSuccess: () => void;
}

const MAX_ROWS = 10000;
const ENV_VALUES: Env[] = ["development", "staging", "production"];

export function MockDataModal({ connId, table, database, onClose, onSuccess }: Props) {
  const { t } = useTranslation();
  const [count, setCount] = useState(50);
  const [populateParents, setPopulateParents] = useState(true);
  const [locale, setLocale] = useState("global");
  const [columns, setColumns] = useState<MockColumnState[]>([]);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const rawEnv = useConnectionStore((c) => String(c.savedConnections.find((x) => x.id === connId)?.advanced?.environment_tag ?? ""));
  const env = ENV_VALUES.find((e) => e === rawEnv);
  const isProduction = env === "production";
  const [error, setError] = useState("");
  const { toast } = useToast();

  useEffect(() => {
    setLoading(true);
    setError("");

    Promise.all([
      describeTable(connId, table, database),
      listForeignKeys(connId, table, database).catch(() => [] as ForeignKeyInfo[])
    ])
      .then(([cols, fks]) => {
        // Map foreign key details to child columns
        const fkMap = new Map<string, { fk: ForeignKeyInfo; parentDesc: string }>();
        fks.forEach((fk) => {
          const childCols = fk.columns.split(",").map((s) => s.trim());
          childCols.forEach((cCol) => {
            fkMap.set(cCol, {
              fk,
              parentDesc: `${fk.referenced_table}(${fk.referenced_columns})`
            });
          });
        });

        const states = cols.map((col) => {
          const fkDetails = fkMap.get(col.name);
          const isFk = !!fkDetails;
          
          let defaultGen = "default";
          if (isFk) {
            defaultGen = "foreign_key";
          } else {
            // Pre-detect generator type to show in dropdown
            defaultGen = detectGeneratorType(col);
          }

          return {
            name: col.name,
            data_type: col.data_type,
            nullable: col.nullable,
            is_pk: col.is_pk,
            is_fk: isFk,
            fk_info: fkDetails?.fk,
            generator_type: defaultGen,
            null_percentage: col.nullable && !col.is_pk && !isFk ? 10 : 0,
            min_value: 1,
            max_value: 1000,
            custom_list_str: "",
            unique: col.is_pk,
            date_range: "past",
            text_sequence: false,
            list_sequential: false
          };
        });

        setColumns(states);
      })
      .catch((e) => {
        setError(`${t("mockDataFailedLoadSchema")}: ${e}`);
      })
      .finally(() => {
        setLoading(false);
      });
    // `t` changes with the language; re-running would reset the user's generator settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connId, table, database]);

  const detectGeneratorType = (col: ColumnInfo): string => {
    const name = col.name.toLowerCase();
    const type = col.data_type.toLowerCase();

    if (col.is_pk || name === "id" || name.endsWith("_id") || type.includes("uuid")) {
      return "uuid";
    }
    if (name.includes("email")) return "email";
    if (name.includes("phone") || name.includes("tel")) return "phone";
    if (name.includes("name")) return "name";
    if (name.includes("address")) return "address";
    if (
      name.includes("created") ||
      name.includes("updated") ||
      type.includes("date") ||
      type.includes("time") ||
      type.includes("timestamp")
    ) {
      return "timestamp";
    }
    if (type.includes("bool")) return "boolean";
    if (
      type.includes("int") ||
      type.includes("serial") ||
      type.includes("float") ||
      type.includes("double") ||
      type.includes("decimal") ||
      type.includes("numeric")
    ) {
      return "number";
    }
    return "lorem";
  };

  const handleColumnChange = (name: string, patch: Partial<MockColumnState>) => {
    setColumns((prev) => prev.map((c) => (c.name === name ? { ...c, ...patch } : c)));
  };

  const handleSubmit = async () => {
    setIsConfirmOpen(false);
    setGenerating(true);
    setError("");

    try {
      // Range validation
      for (const col of columns) {
        if (
          (col.generator_type === "number" || col.generator_type === "custom_range") &&
          col.min_value !== undefined &&
          col.max_value !== undefined &&
          col.min_value > col.max_value
        ) {
          setError(t("mockDataErrorInvalidRange").replace("{name}", col.name));
          setGenerating(false);
          return;
        }
      }

      const backendCols = columns.map((col) => {
        let list: string[] | undefined = undefined;
        if (col.generator_type === "custom_list" && col.custom_list_str) {
          list = col.custom_list_str
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        }

        return {
          name: col.name,
          generator_type: col.generator_type,
          min_value: col.min_value,
          max_value: col.max_value,
          custom_list: list,
          null_percentage: col.null_percentage,
          unique: col.unique,
          date_range: col.date_range,
          text_sequence: col.text_sequence,
          list_sequential: col.list_sequential
        };
      });

      await generateMockData(
        connId,
        table,
        {
          count,
          populate_parents: populateParents,
          locale,
          columns: backendCols,
        },
        database
      );

      toast(t("mockDataSuccess"), "success");
      onSuccess();
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setGenerating(false);
    }
  };

  const disabledReason = loading ? t("mockDataLoadingSchema") : columns.length === 0 ? t("mockDataNoColumns") : undefined;
  const summary = t("mockDataSummary").replace("{count}", String(count)).replace("{table}", table);

  return (
    <>
      <Modal
        title={`${t("mockDataModalTitle")} "${table}"`}
        icon="sparkles"
        size="xl"
        minWidth={650}
        minHeight={450}
        height={600}
        onClose={onClose}
        footerStart={<span className="ed-t-body block max-w-[420px] truncate text-[var(--text-secondary)]" title={summary}>{summary}</span>}
        footer={
          <>
            <Button onClick={onClose} disabled={generating}>{t("cancelButton")}</Button>
            <Button
              variant="primary"
              icon="sparkles"
              loading={generating}
              onClick={() => setIsConfirmOpen(true)}
              disabled={loading || columns.length === 0}
              disabledReason={disabledReason}
            >
              {generating ? t("mockDataGenerating") : t("mockDataGenerateButton")}
            </Button>
          </>
        }
      >
        <div className="flex h-full min-h-0 flex-col gap-3">
          {error && <Alert tone="destructive" details={error} onDismiss={() => setError("")}>{t("mockDataFailedGenerate")}</Alert>}
          {loading ? (
            <div className="flex flex-col gap-2" aria-label={t("mockDataLoadingSchema")}>
              <Skeleton height={28} />
              <Skeleton height={200} />
            </div>
          ) : (
            <>
              <div
                role="toolbar"
                aria-label={t("mockDataModalTitle")}
                className="flex flex-wrap items-center gap-3 rounded-[var(--radius-surface-compact)] border border-[var(--separator)] bg-[var(--surface-secondary)] px-3 py-2"
              >
                <span className="ed-t-body">{t("mockDataCountLabel")}</span>
                <Input
                  size="sm"
                  type="number"
                  min={1}
                  max={MAX_ROWS}
                  className="w-24 [&_input]:text-left"
                  aria-label={t("mockDataCountLabel")}
                  value={count}
                  onChange={(e) => setCount(Math.min(MAX_ROWS, Math.max(1, parseInt(e.target.value) || 0)))}
                />
                <span className="ed-t-body">{t("mockDataLocaleLabel")}</span>
                <Select
                  size="sm"
                  aria-label={t("mockDataLocaleLabel")}
                  value={locale}
                  onChange={(e) => setLocale(e.target.value)}
                  options={[
                    { value: "global", label: t("mockDataLocaleGlobal") },
                    { value: "vi", label: t("mockDataLocaleVi") },
                    { value: "en", label: t("mockDataLocaleEn") },
                  ]}
                />
                <Switch checked={populateParents} onChange={setPopulateParents} label={t("mockDataPopulateParentsLabel")} />
              </div>
              <MockColumnsTable columns={columns} onChange={handleColumnChange} />
            </>
          )}
        </div>
      </Modal>
      <ConfirmDialog
        open={isConfirmOpen}
        title={t("mockDataConfirmTitle")}
        confirmLabel={t("mockDataGenerateButton")}
        confirmIcon="sparkles"
        variant="destructive-primary"
        confirmText={isProduction ? table : undefined}
        impact={[
          { label: t("mockDataConfirmRows"), value: count.toLocaleString(), tone: "warning" },
          { label: t("operationTarget"), value: table },
        ]}
        alert={{ body: t("mockDataConfirmDesc") }}
        onConfirm={() => void handleSubmit()}
        onCancel={() => setIsConfirmOpen(false)}
      >
        {env && <EnvironmentBadge env={env} />}
      </ConfirmDialog>
    </>
  );
}
