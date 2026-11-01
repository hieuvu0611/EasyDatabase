import { useState, useEffect } from "react";
import { useErStore, type TableSchema } from "./erStore";
import {
  Alert,
  Button,
  Checkbox,
  ConfirmDialog,
  Drawer,
  EmptyState,
  FormField,
  IconButton,
  Input,
  SectionLabel,
  Select,
} from "../../shared/ds";
import type { ColumnInfo } from "../../shared/types";
import { useTranslation } from "../../hooks/useTranslation";

const COMMON_TYPES = [
  "INT",
  "BIGINT",
  "SMALLINT",
  "SERIAL",
  "UUID",
  "VARCHAR(255)",
  "TEXT",
  "BOOLEAN",
  "DATE",
  "TIMESTAMP",
  "TIMESTAMPTZ",
  "DECIMAL(10,2)",
  "FLOAT8",
  "JSON",
  "JSONB",
  "BLOB",
  "ObjectId", // MongoDB
  "mixed",    // MongoDB
];

const PRESETS = [
  { key: "tdColorBlue" as const, value: "#3b82f6" },
  { key: "tdColorEmerald" as const, value: "#10b981" },
  { key: "tdColorPurple" as const, value: "#8b5cf6" },
  { key: "tdColorOrange" as const, value: "#f97316" },
  { key: "tdColorRed" as const, value: "#ef4444" },
  { key: "tdColorSlate" as const, value: "#64748b" },
];

type EditableColumn = ColumnInfo & { _origName?: string };

export function TableDesignerDrawer() {
  const { t } = useTranslation();
  const selectedTableId = useErStore((s) => s.selectedTableId);
  const setSelectedTableId = useErStore((s) => s.setSelectedTableId);
  const currentSchema = useErStore((s) => s.currentSchema);
  const updateTable = useErStore((s) => s.updateTable);
  const deleteTable = useErStore((s) => s.deleteTable);
  const updateNodeColor = useErStore((s) => s.updateNodeColor);
  const selectedNodeColor = useErStore((s) =>
    s.selectedTableId
      ? (s.nodes.find((n) => n.id === s.selectedTableId)?.data?.color as string | undefined)
      : undefined
  );
  const [tableName, setTableName] = useState("");
  const [columns, setColumns] = useState<EditableColumn[]>([]);
  const [color, setColor] = useState("#3b82f6");
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState(false);

  // Load selected table schema when selectedTableId changes
  useEffect(() => {
    if (selectedTableId && currentSchema?.tables[selectedTableId]) {
      const table = currentSchema.tables[selectedTableId];
      setTableName(table.name);
      setColumns(table.columns.map((c) => ({ ...c, _origName: c.name })));

      if (selectedNodeColor) {
        setColor(selectedNodeColor);
      }
    }
  }, [selectedTableId, currentSchema, selectedNodeColor]);

  if (!selectedTableId || !currentSchema?.tables[selectedTableId]) return null;

  const table = currentSchema.tables[selectedTableId];

  const handleAddColumn = () => {
    const newCol: EditableColumn = {
      name: `column_${columns.length + 1}`,
      data_type: "VARCHAR(255)",
      nullable: true,
      is_pk: false,
    };
    setColumns([...columns, newCol]);
  };

  const handleUpdateColumn = (index: number, field: keyof ColumnInfo, value: any) => {
    const nextCols = [...columns];
    nextCols[index] = {
      ...nextCols[index],
      [field]: value,
    };
    
    // If setting to PK, maybe uncheck nullable for safety
    if (field === "is_pk" && value === true) {
      nextCols[index].nullable = false;
    }
    
    setColumns(nextCols);
  };

  const handleDeleteColumn = (index: number) => {
    setColumns(columns.filter((_, idx) => idx !== index));
  };

  const handleApply = () => {
    if (!tableName.trim()) return;
    
    const colRenameMap = new Map<string, string>();
    for (const col of columns) {
      if (col._origName && col._origName !== col.name) {
        colRenameMap.set(col._origName, col.name);
      }
    }

    const cleanColumns: ColumnInfo[] = columns.map(({ _origName: _, ...rest }) => rest);

    const updatedSchema: TableSchema = {
      name: tableName.trim(),
      columns: cleanColumns,
      foreignKeys: table.foreignKeys,
      indexes: table.indexes, // Keep indexes for simplicity
    };

    updateTable(selectedTableId, updatedSchema, colRenameMap);
    updateNodeColor(updatedSchema.name, color);
    setSelectedTableId(null);
  };

  const handleDelete = () => {
    setShowDeleteConfirmModal(true);
  };

  const handleConfirmDelete = () => {
    deleteTable(selectedTableId);
    setShowDeleteConfirmModal(false);
  };

  const typeOptions = (col: EditableColumn) =>
    COMMON_TYPES.includes(col.data_type)
      ? COMMON_TYPES
      : [col.data_type, ...COMMON_TYPES];

  return (
    <>
      <Drawer
        inline
        width={420}
        title={t("tdDesignerTitle")}
        subtitle={t("tdDesignerDesc")}
        icon="table"
        onClose={() => setSelectedTableId(null)}
        footerStart={
          <Button variant="destructive" onClick={handleDelete}>
            {t("tdDeleteTableBtn")}
          </Button>
        }
        footer={
          <>
            <Button onClick={() => setSelectedTableId(null)}>
              {t("cancelButton")}
            </Button>
            <Button variant="primary" onClick={handleApply}>
              {t("tdSaveDesignBtn")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col" style={{ gap: "var(--space-4)" }}>
          <FormField label={t("tdTableNameLabel")}>
            <Input
              mono
              value={tableName}
              onChange={(e) => setTableName(e.target.value)}
              placeholder={t("tdEnterTableNamePlaceholder")}
            />
          </FormField>

          <FormField label={t("tdColorAccentLabel")}>
            <div className="flex items-center" style={{ gap: "var(--space-2)" }}>
              {PRESETS.map((p) => (
                <IconButton
                  key={p.value}
                  size="sm"
                  label={t(p.key)}
                  pressed={color === p.value}
                  icon={
                    <span
                      style={{
                        width: 16,
                        height: 16,
                        borderRadius: "var(--radius-pill)",
                        background: p.value,
                        display: "inline-block",
                      }}
                    />
                  }
                  onClick={() => setColor(p.value)}
                />
              ))}
            </div>
          </FormField>

          <div className="flex flex-col" style={{ gap: "var(--space-2)" }}>
            <SectionLabel
              count={columns.length}
              actions={
                <Button size="sm" icon="plus" onClick={handleAddColumn}>
                  {t("tdAddColBtn")}
                </Button>
              }
            >
              {t("tdColumnsLabel")}
            </SectionLabel>

            {columns.length === 0 ? (
              <EmptyState size="inline" title={t("tdNoColumnsText")} />
            ) : (
              columns.map((col, idx) => (
                <div
                  key={idx}
                  className="flex flex-col"
                  style={{
                    gap: "var(--space-2)",
                    padding: "var(--space-2)",
                    border: "1px solid var(--separator)",
                    borderRadius: "var(--radius-surface-compact)",
                  }}
                >
                  <div className="flex items-center" style={{ gap: "var(--space-2)" }}>
                    <div style={{ flex: 1 }}>
                      <Input
                        mono
                        aria-label={t("tdColNamePlaceholder")}
                        value={col.name}
                        onChange={(e) => handleUpdateColumn(idx, "name", e.target.value)}
                        placeholder={t("tdColNamePlaceholder")}
                      />
                    </div>
                    <IconButton
                      size="sm"
                      variant="destructive"
                      icon="trash"
                      label={t("tdDeleteColTooltip")}
                      onClick={() => handleDeleteColumn(idx)}
                    />
                  </div>
                  <div className="flex items-center" style={{ gap: "var(--space-3)" }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Select
                        aria-label={t("erColumnTypeLabel")}
                        value={col.data_type}
                        options={typeOptions(col)}
                        onChange={(e) => handleUpdateColumn(idx, "data_type", e.target.value)}
                      />
                    </div>
                    <Checkbox
                      label={t("erPrimaryKeyLabel")}
                      checked={col.is_pk}
                      onChange={(e) => handleUpdateColumn(idx, "is_pk", e.target.checked)}
                    />
                    <Checkbox
                      label={t("erNullableLabel")}
                      checked={col.nullable}
                      disabled={col.is_pk}
                      onChange={(e) => handleUpdateColumn(idx, "nullable", e.target.checked)}
                    />
                  </div>
                </div>
              ))
            )}
          </div>

          <Alert tone="warning" compact>
            {t("tdVisualChangesAlert")}
          </Alert>
        </div>
      </Drawer>

      <ConfirmDialog
        open={showDeleteConfirmModal}
        title={t("tdDeleteTableBtn")}
        confirmLabel={t("confirmButton")}
        cancelLabel={t("cancelButton")}
        onConfirm={handleConfirmDelete}
        onCancel={() => setShowDeleteConfirmModal(false)}
      >
        {t("tdConfirmDeleteText").replace("{tableName}", tableName)}
      </ConfirmDialog>
    </>
  );
}
