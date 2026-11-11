import { useEffect, useState, useRef, useCallback } from "react";
import { useShallow } from "zustand/react/shallow";
import { runQuery, describeTable, listForeignKeys, fetchForeignKeyReference, ensureMongoDb, countRows, applyBatchEdits } from "./objectApi";
import { useDataGridStore } from "./dataGridStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { OpenObject } from "../../stores/workspaceStore";
import { tableObject } from "../workspace/workspaceObjects";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import type { QueryResult, ColumnInfo, ForeignKeyInfo } from "../../shared/types";
import { buildColumnIndex, cellAt } from "../../shared/resultSet";
import { quoteIdent, qualifyTable } from "./filter/filterUtils";
import { buildRowDeleteInput, buildRowUpdateInput, getPrimaryKeyColumns } from "./rowIdentity";

export type FkOptions = Map<string, { value: string; label: string }[]>;

/** Loads metadata + a page of rows for an open table and owns paging / sort / filter / save state. */
export function useDataGridData(object: OpenObject) {
  const [result, setResult] = useState<QueryResult | null>(null);
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [foreignKeys, setForeignKeys] = useState<ForeignKeyInfo[]>([]);
  const [fkOptions, setFkOptions] = useState<FkOptions>(new Map());
  const [totalRows, setTotalRows] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(100);
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<"ASC" | "DESC" | null>(null);
  const [appliedFilter, setAppliedFilter] = useState("");
  const [customOrderBy, setCustomOrderBy] = useState("");
  const [isFilterPaused, setIsFilterPaused] = useState(false);
  const [filterError, setFilterError] = useState<string | null>(null);
  // Unfiltered table count. A ref, not state: it must not re-trigger the row fetch.
  const tableTotalRowsRef = useRef<number | null>(null);
  const activeFilterRef = useRef(false);
  activeFilterRef.current = !isFilterPaused && appliedFilter.trim().length > 0;
  const fetchSeqRef = useRef(0);
  const [metadataKey, setMetadataKey] = useState(0);
  const [dataKey, setDataKey] = useState(0);
  const dataVersion = useWorkspaceStore((s) => s.dataVersions.get(object.id) ?? 0);
  useEffect(() => {
    if (dataVersion === 0) return;
    setMetadataKey((k) => k + 1);
    setDataKey((k) => k + 1);
  }, [dataVersion]);
  const [metaError, setMetaError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isFetching, setIsFetching] = useState(false);
  const [autoReload, setAutoReload] = useState(false);
  const [autoReloadInterval, setAutoReloadInterval] = useState(5); // default 5 seconds

  const prevObjectRef = useRef(object.id);
  const prevPageRef = useRef(page);
  const prevPageSizeRef = useRef(pageSize);
  const prevSortColRef = useRef(sortColumn);
  const prevSortDirRef = useRef(sortDirection);
  const prevFilterRef = useRef(appliedFilter);

  const { toast } = useToast();
  const { t } = useTranslation();
  const isMongo = object.engine === "mongodb";
  const primaryKey = columns.find((c) => c.is_pk)?.name ?? null;

  const {
    dirtyCells,
    stagedInsertions,
    stagedDeletions,
    setRowsOffset,
    clearAllDirtyCells,
    clearStagedInsertions,
    clearStagedDeletions,
    clearRowSelection,
    addFilterToHistory,
  } = useDataGridStore(
    useShallow((s) => ({
      dirtyCells: s.dirtyCells,
      stagedInsertions: s.stagedInsertions,
      stagedDeletions: s.stagedDeletions,
      setRowsOffset: s.setRowsOffset,
      clearAllDirtyCells: s.clearAllDirtyCells,
      clearStagedInsertions: s.clearStagedInsertions,
      clearStagedDeletions: s.clearStagedDeletions,
      clearRowSelection: s.clearRowSelection,
      addFilterToHistory: s.addFilterToHistory,
    }))
  );

  const openObject = useWorkspaceStore((s) => s.openObject);
  const setPendingFilter = useWorkspaceStore((s) => s.setPendingFilter);
  const getPendingFilter = useWorkspaceStore((s) => s.getPendingFilter);
  const clearPendingFilter = useWorkspaceStore((s) => s.clearPendingFilter);
  const setRowCount = useWorkspaceStore((s) => s.setRowCount);
  const activeObjectId = useWorkspaceStore((s) => s.activeObjectId);
  const pendingFilter = useWorkspaceStore((s) => s.pendingFilters.get(object.id));
  const isActive = activeObjectId === object.id;

  // Clear staged modifications when switching active tables/objects
  useEffect(() => {
    clearAllDirtyCells();
    clearStagedInsertions();
    clearStagedDeletions();
    clearRowSelection();

    // Check if there is a pending foreign key filter for this tab
    const pending = getPendingFilter(object.id);
    if (pending) {
      setAppliedFilter(pending);
      setIsFilterPaused(false);
      setFilterError(null);
      if (pending.trim()) {
        addFilterToHistory(pending);
      }
      clearPendingFilter(object.id);
    } else {
      setAppliedFilter("");
      setCustomOrderBy("");
      setIsFilterPaused(false);
      setFilterError(null);
    }

    setSortColumn(null);
    setSortDirection(null);
    setCustomOrderBy("");
    setPage(0);
  }, [object.id, getPendingFilter, clearPendingFilter, clearAllDirtyCells, clearStagedInsertions, clearStagedDeletions, clearRowSelection, addFilterToHistory]);

  // Handle foreign key navigation (pending filters) when the tab is already mounted
  useEffect(() => {
    if (pendingFilter !== undefined) {
      setAppliedFilter(pendingFilter);
      setIsFilterPaused(false);
      setFilterError(null);
      if (pendingFilter.trim()) {
        addFilterToHistory(pendingFilter);
      }
      clearPendingFilter(object.id);
    }
  }, [pendingFilter, object.id, clearPendingFilter, addFilterToHistory]);

  const hasChanges = dirtyCells.size > 0 || stagedInsertions.length > 0 || stagedDeletions.size > 0;

  // Auto reload timer - only active when the tab is currently focused
  useEffect(() => {
    if (!autoReload || hasChanges || !isActive) return;

    const intervalId = setInterval(() => {
      setDataKey((k) => k + 1);
    }, autoReloadInterval * 1000);

    return () => clearInterval(intervalId);
  }, [autoReload, autoReloadInterval, hasChanges, isActive]);

  // Structure, FK metadata, and total count — refetched per table, not per page.
  useEffect(() => {
    let cancelled = false;
    const isTableChanged = prevObjectRef.current !== object.id;
    if (isTableChanged) {
      setColumns([]);
      setForeignKeys([]);
      setFkOptions(new Map());
      setTotalRows(null);
      tableTotalRowsRef.current = null;
      setRowCount(object.id, null);
      setPage(0);
      setMetaError("");
      setFilterError(null);
    }

    setMetaError("");
    const fetchMeta = async () => {
      try {
        await ensureMongoDb({ connId: object.connId, engine: object.engine, database: object.database });
        if (cancelled) return;
        const [cols, fks] = await Promise.all([
          describeTable(object.connId, object.table, object.database),
          isMongo
            ? Promise.resolve([] as ForeignKeyInfo[])
            : listForeignKeys(object.connId, object.table, object.database),
        ]);
        if (cancelled) return;
        setColumns(cols);
        setForeignKeys(fks);

        // Fetch FK reference table data for dropdown options
        const fkOptionsMap = new Map<string, { value: string; label: string }[]>();
        const fkPromises: Promise<void>[] = [];

        for (const fk of fks) {
          const fkColumns = fk.columns.split(",").map((c) => c.trim());
          const refTable = fk.referenced_table;

          const promise = fetchForeignKeyReference(
            object.connId,
            refTable,
            object.engine,
            object.database
          ).then((options) => {
            for (const col of fkColumns) {
              fkOptionsMap.set(col, options);
            }
          }).catch((err) => {
            console.error(`Failed to fetch FK reference for ${refTable}:`, err);
          });

          fkPromises.push(promise);
        }

        await Promise.all(fkPromises);
        if (!cancelled) setFkOptions(fkOptionsMap);
      } catch (e) {
        if (!cancelled) setMetaError(String(e));
      }
    };

    const fetchCount = async () => {
      try {
        await ensureMongoDb({ connId: object.connId, engine: object.engine, database: object.database });
        if (cancelled) return;
        const total = await countRows(object.connId, object.table, object.database);
        if (cancelled) return;
        tableTotalRowsRef.current = total;
        if (!activeFilterRef.current) setTotalRows(total);
        setRowCount(object.id, total);
      } catch (e) {
        if (!cancelled) setMetaError(String(e));
      }
    };

    void fetchMeta();
    void fetchCount();
    return () => { cancelled = true; };
  }, [isMongo, object.connId, object.table, object.engine, object.database, object.id, metadataKey, setRowCount]);

  // Row data — refetched when the page, page size, filter, or sorting changes.
  useEffect(() => {
    const isTableChanged = prevObjectRef.current !== object.id;

    // Update refs to current values
    prevObjectRef.current = object.id;
    prevPageRef.current = page;
    prevPageSizeRef.current = pageSize;
    prevSortColRef.current = sortColumn;
    prevSortDirRef.current = sortDirection;
    prevFilterRef.current = appliedFilter;

    if (isTableChanged) {
      setResult(null);
    }
    setIsFetching(true);

    const activeFilter = !isFilterPaused ? appliedFilter.trim() : "";
    const seq = ++fetchSeqRef.current;
    let isCancelled = false;

    const fetchPage = async () => {
      try {
        await ensureMongoDb({ connId: object.connId, engine: object.engine, database: object.database });
        if (isCancelled || seq !== fetchSeqRef.current) return;

        let query = "";
        const qualifiedTable = qualifyTable(object.table, object.engine, object.database);
        if (object.engine === "mongodb") {
          const filterJson = activeFilter || "{}";
          query = `db.${object.table}.find(${filterJson})`;
          if (customOrderBy.trim()) {
            query += `.sort(${customOrderBy.trim()})`;
          } else if (sortColumn) {
            query += `.sort({${JSON.stringify(sortColumn)}:${sortDirection === "ASC" ? 1 : -1}})`;
          }
          query += `.limit(${pageSize}).skip(${page * pageSize})`;
        } else {
          query = `SELECT * FROM ${qualifiedTable}`;
          
          if (activeFilter) {
            query += ` WHERE ${activeFilter}`;
          }

          if (customOrderBy.trim()) {
            query += ` ORDER BY ${customOrderBy.trim()}`;
          } else if (sortColumn) {
            query += ` ORDER BY ${quoteIdent(sortColumn, object.engine)} ${sortDirection}`;
          }

          query += ` LIMIT ${pageSize} OFFSET ${page * pageSize}`;
        }

        const data = await runQuery(object.connId, query, object.database);
        if (isCancelled || seq !== fetchSeqRef.current) return;

        setResult(data);
        setRowsOffset(data.rows.length);
        setFilterError(null);

        // Update total rows for pagination if filter is applied
        if (activeFilter) {
          if (object.engine === "mongodb") {
            try {
              const countQuery = `db.${object.table}.countDocuments(${activeFilter})`;
              const countRes = await runQuery(object.connId, countQuery, object.database);
              if (isCancelled || seq !== fetchSeqRef.current) return;
              const count = Number(cellAt(countRes.rows?.[0], 0) ?? data.rows.length);
              setTotalRows(count);
            } catch {}
          } else {
            try {
              const countQuery = `SELECT COUNT(*) as count FROM ${qualifiedTable} WHERE ${activeFilter}`;
              const countRes = await runQuery(object.connId, countQuery, object.database);
              if (isCancelled || seq !== fetchSeqRef.current) return;
              const countVal = cellAt(countRes.rows?.[0], 0);
              if (countVal !== undefined && countVal !== null) {
                setTotalRows(Number(countVal));
              }
            } catch {}
          }
        } else {
          setTotalRows(tableTotalRowsRef.current);
        }
      } catch (e) {
        if (!isCancelled && seq === fetchSeqRef.current) {
          setFilterError(String(e));
        }
      } finally {
        if (!isCancelled && seq === fetchSeqRef.current) {
          setIsFetching(false);
        }
      }
    };
    fetchPage();

    return () => {
      isCancelled = true;
    };
  }, [object.connId, object.table, object.engine, object.database, object.id, page, pageSize, sortColumn, sortDirection, appliedFilter, customOrderBy, isFilterPaused, dataKey, setRowsOffset]);

  const handleSortToggle = useCallback((column: string) => {
    setPage(0);
    if (sortColumn === column) {
      if (sortDirection === "ASC") {
        setSortDirection("DESC");
      } else {
        setSortColumn(null);
        setSortDirection(null);
      }
    } else {
      setSortColumn(column);
      setSortDirection("ASC");
    }
  }, [sortColumn, sortDirection]);

  const handleApplyFilter = useCallback((customFilter?: string, customOrder?: string) => {
    setPage(0);
    const targetFilter = customFilter !== undefined ? customFilter : "";
    setAppliedFilter(targetFilter);
    if (customOrder !== undefined) {
      setCustomOrderBy(customOrder);
    }
    setIsFilterPaused(false);
    if (targetFilter.trim()) {
      addFilterToHistory(targetFilter);
    }
  }, [addFilterToHistory]);

  const handleTogglePause = useCallback(() => {
    setIsFilterPaused((prev) => !prev);
    setPage(0);
  }, []);

  const handleClearFilter = useCallback(() => {
    setPage(0);
    setAppliedFilter("");
    setCustomOrderBy("");
    setIsFilterPaused(false);
    setFilterError(null);
  }, []);

  const handleFkClick = useCallback((column: string, value: unknown) => {
    const fk = foreignKeys.find((f) => {
      const cols = f.columns.split(",").map((c) => c.trim());
      return cols.includes(column);
    });
    if (!fk) return;

    const refTable = fk.referenced_table;
    const refColumn = fk.referenced_columns.split(",")[0]?.trim();
    if (!refColumn) return;

    const targetObj = tableObject({ id: object.connId, db_type: object.engine }, refTable, object.database);
    const filterValue = typeof value === "number" ? value : `'${String(value).replace(/'/g, "''")}'`;
    const filterStr = `${quoteIdent(refColumn, object.engine)} = ${filterValue}`;

    setPendingFilter(targetObj.id, filterStr);
    openObject(targetObj);
  }, [foreignKeys, object, openObject, setPendingFilter]);

  const handleSaveBatch = async () => {
    if (!result) return;
    const primaryKeys = getPrimaryKeyColumns(columns, primaryKey);
    if ((dirtyCells.size > 0 || stagedDeletions.size > 0) && primaryKeys.length === 0) {
      toast(t("gridUpdateNoPk"), "error");
      return;
    }
    setIsSaving(true);

    try {
      await ensureMongoDb(object);
      const updates: any[] = [];
      const deletes: any[] = [];
      const inserts: any[] = [];

      // 1. Process Updates (coalesce multiple cell edits on the same row into one UpdateRowInput)
      const isMongo = object.engine === "mongodb";
      const colIdx = buildColumnIndex(result.columns);
      const rowUpdatesMap = new Map<
        number,
        {
          row: typeof result.rows[number];
          values: Record<string, unknown>;
          expected: Record<string, unknown>;
        }
      >();
      Array.from(dirtyCells.values()).forEach((edit) => {
        const row = result.rows[edit.rowIndex];
        if (!row || primaryKeys.length === 0) return;
        let entry = rowUpdatesMap.get(edit.rowIndex);
        if (!entry) {
          entry = {
            row,
            values: {},
            expected: {},
          };
          rowUpdatesMap.set(edit.rowIndex, entry);
        }
        entry.values[edit.column] = edit.newValue;
        if (isMongo) {
          entry.expected[edit.column] = edit.originalValue ?? null;
        }
      });
      rowUpdatesMap.forEach((entry) => {
        updates.push(
          buildRowUpdateInput(
            object.table,
            object.database,
            entry.row,
            colIdx,
            primaryKeys,
            entry.values,
            isMongo ? entry.expected : undefined,
          ),
        );
      });

      // 2. Process Deletions
      Array.from(stagedDeletions).forEach((pkValue) => {
        if (primaryKeys.length === 0) return;
        deletes.push(buildRowDeleteInput(object.table, object.database, pkValue, primaryKeys));
      });

      // 3. Process Insertions
      stagedInsertions.forEach((row) => {
        const values: Record<string, unknown> = {};
        Object.keys(row).forEach((k) => {
          if (row[k] !== "" && row[k] !== null) {
            values[k] = row[k];
          }
        });
        inserts.push({
          table: object.table,
          namespace: object.database,
          values,
        });
      });

      // Execute single batch save operation
      const batchRes = await applyBatchEdits(object.connId, {
        table: object.table,
        namespace: object.database,
        updates,
        inserts,
        deletes,
      });
      const warnLog = batchRes?.execution_log?.find((l) => l.status === "warning");
      if (warnLog?.sql) {
        toast(warnLog.sql, "info");
      }

      // Anything the agent was shown from this table is now out of date.
      useWorkspaceStore.getState().bumpDataVersion(object.id);
      // Success: Clear all staged changes and reload grid
      clearAllDirtyCells();
      clearStagedInsertions();
      clearStagedDeletions();
      clearRowSelection();
      setDataKey((k) => k + 1);
      setMetadataKey((k) => k + 1);
    } catch (e) {
      toast(t("gridSaveFailed").replace("{error}", String(e)), "error");
    } finally {
      setIsSaving(false);
    }
  };

  return {
    result,
    columns,
    primaryKey,
    foreignKeys,
    fkOptions,
    totalRows,
    page,
    setPage,
    pageSize,
    setPageSize,
    sortColumn,
    sortDirection,
    appliedFilter,
    customOrderBy,
    setCustomOrderBy,
    isFilterPaused,
    filterError,
    metaError,
    isSaving,
    isFetching,
    autoReload,
    setAutoReload,
    autoReloadInterval,
    setAutoReloadInterval,
    handleSortToggle,
    handleApplyFilter,
    handleTogglePause,
    handleClearFilter,
    handleFkClick,
    handleSaveBatch,
    refresh: () => {
      setMetadataKey((k) => k + 1);
      setDataKey((k) => k + 1);
    },
  };
}
