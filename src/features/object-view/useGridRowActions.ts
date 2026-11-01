import { useCallback, useMemo } from "react";
import { useDataGridStore } from "./dataGridStore";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { rowToObject, uniqueColumnKeys } from "../../shared/resultSet";
import type { ColumnInfo, QueryResult, Row } from "../../shared/types";
import { extractRowDeletionKey, getPrimaryKeyColumns } from "./rowIdentity";

interface Params {
  result: QueryResult;
  allRows: Row[];
  primaryKey: string | null;
  columns?: Iterable<ColumnInfo>;
  columnIndex: ReadonlyMap<string, number>;
}

/** Add / delete / copy row actions shared by the toolbar and the row context menu. */
export function useGridRowActions({ result, allRows, primaryKey, columns, columnIndex }: Params) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const primaryKeys = useMemo(
    () => getPrimaryKeyColumns(columns ?? [], primaryKey),
    [columns, primaryKey],
  );
  const hasPk = primaryKeys.length > 0;
  const addStagedRow = useDataGridStore((s) => s.addStagedRow);
  const removeStagedRow = useDataGridStore((s) => s.removeStagedRow);
  const toggleStagedDeletion = useDataGridStore((s) => s.toggleStagedDeletion);
  const addMultipleStagedDeletions = useDataGridStore((s) => s.addMultipleStagedDeletions);
  const clearRowSelection = useDataGridStore((s) => s.clearRowSelection);
  const selectedRowIndices = useDataGridStore((s) => s.selectedRowIndices);
  const selectedCell = useDataGridStore((s) => s.selectedCell);
  const rowsOffset = useDataGridStore((s) => s.rowsOffset);

  const addRow = useCallback(() => addStagedRow(result.columns), [addStagedRow, result.columns]);

  const hasTarget = selectedRowIndices.size > 0 || selectedCell !== null;
  // A saved row can only be deleted through its primary key; staged inserts need none.
  const canDelete =
    selectedRowIndices.size > 0 || (selectedCell !== null && (hasPk || selectedCell.rowIndex >= rowsOffset));
  const deleteDisabledReason = canDelete
    ? undefined
    : selectedCell !== null
    ? t("gridDeleteNoPk")
    : t("gridDeleteSelectRow");

  const deleteSelected = useCallback(() => {
    if (selectedRowIndices.size > 0) {
      const stagedIndices: number[] = [];
      const pkDeletions: unknown[] = [];
      let skippedNoPk = false;
      selectedRowIndices.forEach((rowIndex) => {
        if (rowIndex >= rowsOffset) {
          stagedIndices.push(rowIndex - rowsOffset);
          return;
        }
        const row = result.rows[rowIndex];
        if (!row) return;
        if (!hasPk) {
          skippedNoPk = true;
          return;
        }
        const pk = extractRowDeletionKey(row, columnIndex, primaryKeys);
        if (pk !== undefined) pkDeletions.push(pk);
      });
      stagedIndices.sort((a, b) => b - a).forEach((idx) => removeStagedRow(idx));
      if (pkDeletions.length > 0) addMultipleStagedDeletions(pkDeletions);
      if (skippedNoPk) toast(t("gridDeleteNoPkToast"), "error");
      clearRowSelection();
      return;
    }
    if (selectedCell === null) return;
    const rowIndex = selectedCell.rowIndex;
    if (rowIndex >= rowsOffset) {
      removeStagedRow(rowIndex - rowsOffset);
      return;
    }
    const row = result.rows[rowIndex];
    if (!row) return;
    if (!hasPk) {
      toast(t("gridDeleteNoPkToast"), "error");
      return;
    }
    const pk = extractRowDeletionKey(row, columnIndex, primaryKeys);
    if (pk !== undefined) toggleStagedDeletion(pk);
  }, [
    selectedRowIndices, selectedCell, rowsOffset, result.rows, hasPk, primaryKeys, columnIndex,
    removeStagedRow, addMultipleStagedDeletions, toggleStagedDeletion, clearRowSelection, toast, t,
  ]);

  const copySelectedAsJson = useCallback(() => {
    const keys = uniqueColumnKeys(result.columns);
    if (selectedRowIndices.size > 0) {
      const rows = Array.from(selectedRowIndices)
        .map((idx) => allRows[idx])
        .filter(Boolean)
        .map((r) => rowToObject(keys, r));
      void navigator.clipboard.writeText(JSON.stringify(rows, null, 2));
      toast(t("gridCopiedRows").replace("{n}", String(rows.length)), "success");
      return;
    }
    const row = selectedCell ? allRows[selectedCell.rowIndex] : undefined;
    if (!row) return;
    void navigator.clipboard.writeText(JSON.stringify(rowToObject(keys, row), null, 2));
    toast(t("gridCopiedRows").replace("{n}", "1"), "success");
  }, [result.columns, allRows, selectedRowIndices, selectedCell, toast, t]);

  return { addRow, deleteSelected, copySelectedAsJson, canDelete, deleteDisabledReason, canCopy: hasTarget };
}
