import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import type { QueryResult, ColumnInfo } from "../../shared/types";
import { rowsToObjects, withCellUpdated, cellAt, cellByName, buildColumnIndex } from "../../shared/resultSet";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { OpenObject } from "../../stores/workspaceStore";
import { ensureMongoDb, describeTable, countRows, runQuery } from "./objectApi";
import { insertRow, updateRow, deleteRow, insertDocument, replaceDocument, deleteDocuments } from "./editApi";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { parseMongoQuery } from "../../lib/mongoQueryParser";
import { useProgressiveCount } from "./useProgressiveCount";
import { qualifyTable } from "./filter/filterUtils";
import { deserializeDocPkKey, serializeDocPkKey } from "./documentFieldTypes";

/** Cards mounted per task: a 500-doc page mounted at once is one ~40k-node, ~65ms+ long task. */
const CARD_RENDER_CHUNK = 50;

/** Data, filters, paging, selection and mutations behind the Tree (document) view. */
export function useDocumentData(object: OpenObject) {
  const [result, setResult] = useState<QueryResult | null>(null);
  // Objects are derived once per result; rows on the wire are positional arrays.
  const docs = useMemo(() => (result ? rowsToObjects(result) : []), [result]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [totalRows, setTotalRows] = useState<number | null>(null);

  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(100);
  const [mongoFilter, setMongoFilter] = useState("");
  const [appliedFilter, setAppliedFilter] = useState("");
  const [mongoProject, setMongoProject] = useState("");
  const [appliedProject, setAppliedProject] = useState("");
  const [mongoSort, setMongoSort] = useState("");
  const [appliedSort, setAppliedSort] = useState("");
  const [mongoSkip, setMongoSkip] = useState(0);
  const [appliedSkip, setAppliedSkip] = useState(0);
  const [mongoLimit, setMongoLimit] = useState(0);
  const [appliedLimit, setAppliedLimit] = useState(0);
  const [isFilterPaused, setIsFilterPaused] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const dataVersion = useWorkspaceStore((s) => s.dataVersions.get(object.id) ?? 0);
  useEffect(() => {
    if (dataVersion) setRefreshKey((k) => k + 1);
  }, [dataVersion]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const fetchSeqRef = useRef(0);

  const { toast } = useToast();
  const { t } = useTranslation();
  const setRowCount = useWorkspaceStore((s) => s.setRowCount);

  const isMongo = object.engine === "mongodb";
  const primaryKey = columns.find((c) => c.is_pk)?.name ?? "_id";
  // Restart progressive mounting only for a different page/query; a refresh keeps mounted cards.
  const activeFilter = isFilterPaused ? "" : appliedFilter;
  const renderedCount = useProgressiveCount(
    docs.length,
    [object.id, page, pageSize, activeFilter, appliedProject, appliedSort, appliedSkip, appliedLimit].join("\u0000"),
    CARD_RENDER_CHUNK
  );

  // Reset pagination/filters/selections when switching collections
  useEffect(() => {
    setPage(0);
    setIsFilterPaused(false);
    setMongoFilter("");
    setAppliedFilter("");
    setMongoProject("");
    setAppliedProject("");
    setMongoSort("");
    setAppliedSort("");
    setMongoSkip(0);
    setAppliedSkip(0);
    setMongoLimit(0);
    setAppliedLimit(0);
    setResult(null);
    setSelectedIds(new Set());
  }, [object.id]);

  const onToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Fetch metadata: columns structure and count
  useEffect(() => {
    setColumns([]);
    setTotalRows(null);
    setRowCount(object.id, null);
    
    const fetchMeta = async () => {
      try {
        await ensureMongoDb({ connId: object.connId, engine: object.engine, database: object.database });
        const [cols, total] = await Promise.all([
          describeTable(object.connId, object.table, object.database),
          countRows(object.connId, object.table, object.database),
        ]);
        setColumns(cols);
        setTotalRows(total);
        setRowCount(object.id, total);
      } catch (e) {
        console.error("Failed to load metadata:", e);
      }
    };
    fetchMeta();
  }, [object.connId, object.table, object.database, refreshKey, object.id, object.engine, setRowCount]);

  // Load documents
  useEffect(() => {
    const seq = ++fetchSeqRef.current;
    let isCancelled = false;
    setLoading(true);
    setError(null);
    const fetchPage = async () => {
      try {
        await ensureMongoDb({ connId: object.connId, engine: object.engine, database: object.database });
        if (isCancelled || seq !== fetchSeqRef.current) return;
        let queryStr = "";
        let filterJson = "{}";
        const qualifiedTable = qualifyTable(object.table, object.engine, object.database);
        if (isMongo) {
          const filterStr = activeFilter.trim();
          if (filterStr) {
            try {
              const ejsonObj = parseMongoQuery(filterStr);
              filterJson = JSON.stringify(ejsonObj);
            } catch (err) {
              console.warn("Failed to parse MongoDB query on frontend, sending raw:", err);
              filterJson = filterStr;
            }
          }

          let projJson = "";
          if (appliedProject.trim()) {
            try {
              const ejsonObj = parseMongoQuery(appliedProject.trim());
              projJson = JSON.stringify(ejsonObj);
            } catch (err) {
              console.warn("Failed to parse projection JSON:", err);
            }
          }

          let sortJson = "";
          if (appliedSort.trim()) {
            try {
              const ejsonObj = parseMongoQuery(appliedSort.trim());
              sortJson = JSON.stringify(ejsonObj);
            } catch (err) {
              console.warn("Failed to parse sort JSON:", err);
            }
          }

          let chain = `find(${filterJson}${projJson ? `, ${projJson}` : ""})`;

          queryStr = `db.${object.table}.${chain}`;

          if (sortJson) {
            queryStr += `.sort(${sortJson})`;
          }

          const finalLimit = appliedLimit > 0 ? appliedLimit : pageSize;
          const finalSkip = appliedSkip > 0 ? appliedSkip : (page * pageSize);
          queryStr += `.limit(${finalLimit}).skip(${finalSkip})`;
        } else {
          queryStr = `SELECT * FROM ${qualifiedTable}`;
          if (activeFilter.trim()) {
            queryStr += ` WHERE ${activeFilter}`;
          }
          queryStr += ` LIMIT ${pageSize} OFFSET ${page * pageSize}`;
        }
        const data = await runQuery(object.connId, queryStr, object.database);
        if (isCancelled || seq !== fetchSeqRef.current) return;
        setResult(data);
        // Clear old selections when new page loads
        setSelectedIds(new Set());

        // Fetch matching count based on active filter
        try {
          if (isMongo) {
            const countQuery = `db.${object.table}.countDocuments(${filterJson})`;
            const countData = await runQuery(object.connId, countQuery, object.database);
            if (isCancelled || seq !== fetchSeqRef.current) return;
            const total = Number(cellAt(countData.rows[0], 0) ?? 0);
            setTotalRows(total);
            setRowCount(object.id, total);
          } else {
            let countQuery = `SELECT COUNT(*) as count FROM ${qualifiedTable}`;
            if (activeFilter.trim()) {
              countQuery += ` WHERE ${activeFilter}`;
            }
            const countData = await runQuery(object.connId, countQuery, object.database);
            if (isCancelled || seq !== fetchSeqRef.current) return;
            const total = Number(cellAt(countData.rows[0], 0) ?? 0);
            setTotalRows(total);
            setRowCount(object.id, total);
          }
        } catch (countErr) {
          console.warn("Failed to fetch matching count:", countErr);
        }
      } catch (e) {
        if (isCancelled || seq !== fetchSeqRef.current) return;
        setError(String(e));
        setResult(null);
      } finally {
        if (!isCancelled && seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    };
    fetchPage();
    return () => {
      isCancelled = true;
    };
  }, [
    object.connId,
    object.table,
    object.engine,
    object.database,
    isMongo,
    page,
    pageSize,
    activeFilter,
    appliedProject,
    appliedSort,
    appliedSkip,
    appliedLimit,
    refreshKey,
    object.id,
    setRowCount,
  ]);

  const handleInsert = async (json: string) => {
    const document = JSON.parse(json);
    if (isMongo) {
      await insertDocument(object.connId, {
        collection: object.table,
        namespace: object.database,
        document,
      });
    } else {
      await insertRow(object.connId, {
        table: object.table,
        namespace: object.database,
        values: document,
      });
    }
    setRefreshKey(k => k + 1);
  };

  const handleEdit = useCallback(async (pkValue: unknown, json: string) => {
    const replacement = JSON.parse(json);
    if (isMongo) {
      const res = await replaceDocument(object.connId, {
        collection: object.table,
        namespace: object.database,
        filter: { _id: pkValue },
        replacement,
      });
      const matched = cellAt(res.rows?.[0], 0);
      if (matched === 0) {
        throw new Error(`No matching document found for _id=${JSON.stringify(pkValue)}`);
      }
    } else {
      await updateRow(object.connId, {
        table: object.table,
        namespace: object.database,
        pk_column: primaryKey,
        pk_value: pkValue,
        values: replacement,
      });
    }
    setRefreshKey(k => k + 1);
  }, [isMongo, object.connId, object.table, object.database, primaryKey]);

  const handleUpdateField = useCallback(async (pkValue: unknown, key: string, newValue: unknown) => {
    if (isMongo) {
      await updateRow(object.connId, {
        table: object.table,
        namespace: object.database,
        pk_column: "_id",
        pk_value: pkValue,
        values: { [key]: newValue },
      });
    } else {
      await updateRow(object.connId, {
        table: object.table,
        namespace: object.database,
        pk_column: primaryKey,
        pk_value: pkValue,
        values: { [key]: newValue },
      });
    }
    const targetKey = serializeDocPkKey(pkValue);
    setResult((prev) => {
      if (!prev) return prev;
      const index = buildColumnIndex(prev.columns);
      const rowIndex = prev.rows.findIndex((row) => {
        const idVal =
          cellByName(row, index, primaryKey) ?? cellByName(row, index, "_id") ?? cellByName(row, index, "id");
        return serializeDocPkKey(idVal) === targetKey;
      });
      return rowIndex === -1 ? prev : withCellUpdated(prev, rowIndex, key, newValue);
    });
  }, [isMongo, object.connId, object.table, object.database, primaryKey]);

  const handleDelete = useCallback(async (doc: Record<string, unknown>) => {
    const pkValue =
      doc[primaryKey] !== undefined
        ? doc[primaryKey]
        : doc._id !== undefined
        ? doc._id
        : doc.id;
    if (pkValue === undefined || pkValue === null) return;
    if (isMongo) {
      await deleteDocuments(object.connId, {
        collection: object.table,
        namespace: object.database,
        filter: { _id: pkValue },
      });
    } else {
      await deleteRow(object.connId, {
        table: object.table,
        namespace: object.database,
        pk_column: primaryKey,
        pk_value: pkValue,
      });
    }
    setRefreshKey(k => k + 1);
  }, [isMongo, object.connId, object.table, object.database, primaryKey]);

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    setLoading(true);
    try {
      const promises = Array.from(selectedIds).map(async (serializedId) => {
        const pkValue = deserializeDocPkKey(serializedId);
        if (isMongo) {
          await deleteDocuments(object.connId, {
            collection: object.table,
            namespace: object.database,
            filter: { _id: pkValue },
          });
        } else {
          await deleteRow(object.connId, {
            table: object.table,
            namespace: object.database,
            pk_column: primaryKey,
            pk_value: pkValue,
          });
        }
      });
      await Promise.all(promises);
      setSelectedIds(new Set());
      setRefreshKey(k => k + 1);
      toast(t("docDeleteDone").replace("{n}", String(promises.length)), "success");
    } catch (e) {
      toast(t("docDeleteFailed").replace("{error}", String(e)), "error");
    } finally {
      setLoading(false);
    }
  };

  const handlePageChange = (newPage: number) => {
    setPage(newPage);
  };

  const handlePageSizeChange = (newSize: number) => {
    setPageSize(newSize);
    setPage(0);
  };

  const handleApplyFilter = (nextFilter?: string, nextOrderBy?: string) => {
    setPage(0);
    setIsFilterPaused(false);
    const resolvedFilter = nextFilter !== undefined ? nextFilter : mongoFilter;
    const resolvedSort = nextOrderBy !== undefined ? nextOrderBy : mongoSort;
    setMongoFilter(resolvedFilter);
    setAppliedFilter(resolvedFilter);
    setAppliedProject(mongoProject);
    setMongoSort(resolvedSort);
    setAppliedSort(resolvedSort);
    setAppliedSkip(mongoSkip);
    setAppliedLimit(mongoLimit);
  };

  const handleClearFilter = () => {
    setPage(0);
    setIsFilterPaused(false);
    setMongoFilter("");
    setAppliedFilter("");
    setMongoProject("");
    setAppliedProject("");
    setMongoSort("");
    setAppliedSort("");
    setMongoSkip(0);
    setAppliedSkip(0);
    setMongoLimit(0);
    setAppliedLimit(0);
  };
  const allPageIds = docs
    .map((r) => {
      const pk = r[primaryKey] !== undefined ? r[primaryKey] : r._id !== undefined ? r._id : r.id;
      return pk !== undefined && pk !== null ? serializeDocPkKey(pk) : null;
    })
    .filter((id): id is string => id !== null && id !== "");
  const isAllSelected = allPageIds.length > 0 && selectedIds.size === allPageIds.length;

  return {
    result, docs, loading, error, columns, totalRows,
    page, pageSize, isMongo, primaryKey, renderedCount,
    mongoFilter, setMongoFilter, appliedFilter, setAppliedFilter,
    mongoProject, setMongoProject, mongoSort, setMongoSort,
    mongoSkip, setMongoSkip, mongoLimit, setMongoLimit,
    isFilterPaused, setIsFilterPaused,
    setPage, setRefreshKey, selectedIds, setSelectedIds, onToggleSelect,
    allPageIds, isAllSelected,
    handleInsert, handleEdit, handleUpdateField, handleDelete, handleBulkDelete,
    handlePageChange, handlePageSizeChange, handleApplyFilter, handleClearFilter,
  };
}
