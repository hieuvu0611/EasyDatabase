import { useEffect, useState } from "react";
import { Alert, Badge, CodeBlock, SegmentedControl, Spinner } from "../../shared/ds";
import { runQuery, ensureMongoDb, countRows } from "./objectApi";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { OpenObject } from "../../stores/workspaceStore";
import { useTranslation } from "../../hooks/useTranslation";
import { rowsToObjects } from "../../shared/resultSet";
import { qualifyTable } from "./filter/filterUtils";
import { ObjectViewToolbar } from "./ObjectViewToolbar";
import { PanelPager } from "./DataGridFooter";

type TextFormat = "json" | "jsonl";

const DEFAULT_PAGE_SIZE = 100;

function formatRows(rows: Record<string, unknown>[], format: TextFormat): string {
  return format === "jsonl" ? rows.map((r) => JSON.stringify(r)).join("\n") : JSON.stringify(rows, null, 2);
}

function buildQuery(object: OpenObject, page: number, pageSize: number): string {
  if (object.engine === "mongodb") {
    return `db.${object.table}.find({}).limit(${pageSize}).skip(${page * pageSize})`;
  }
  return `SELECT * FROM ${qualifyTable(object.table, object.engine, object.database)} LIMIT ${pageSize} OFFSET ${page * pageSize}`;
}

/** Text view: the current page of rows as JSON / JSON Lines in a themed CodeBlock. */
export function TextView({ object }: { object: OpenObject }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [format, setFormat] = useState<TextFormat>("json");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const setRowCount = useWorkspaceStore((s) => s.setRowCount);
  const dataVersion = useWorkspaceStore((s) => s.dataVersions.get(object.id) ?? 0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const load = async () => {
      try {
        await ensureMongoDb(object);
        const [res, count] = await Promise.all([
          runQuery(object.connId, buildQuery(object, page, pageSize), object.database),
          countRows(object.connId, object.table, object.database),
        ]);
        if (cancelled) return;
        setRows(rowsToObjects(res));
        setTotal(count);
        setRowCount(object.id, count);
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [object.connId, object.table, object.engine, object.database, object.id, page, pageSize, dataVersion]);

  // A new table starts from its first page.
  useEffect(() => {
    setPage(0);
  }, [object.id]);

  return (
    <>
      <ObjectViewToolbar object={object} isRefreshing={loading}>
        <SegmentedControl
          size="sm"
          label={t("textFormatLabel")}
          value={format}
          onChange={(v) => setFormat(v as TextFormat)}
          options={[
            { value: "json", label: "JSON" },
            { value: "jsonl", label: "JSONL" },
          ]}
        />
        <Badge tone="neutral">{t("textPageRows").replace("{n}", String(rows.length))}</Badge>
      </ObjectViewToolbar>
      <div className="flex-1 min-h-0 overflow-auto p-3 bg-surface">
        {loading && rows.length === 0 && (
          <div className="flex items-center justify-center h-full text-muted">
            <Spinner size={20} />
          </div>
        )}
        {error && (
          <Alert tone="destructive" details={error}>
            {t("gridLoadFailed")}
          </Alert>
        )}
        {!error && !(loading && rows.length === 0) && (
          <CodeBlock code={formatRows(rows, format)} language="json" lineNumbers title={format.toUpperCase()} />
        )}
      </div>
      <PanelPager
        page={page}
        pageSize={pageSize}
        total={total}
        shownRows={rows.length}
        onPageChange={setPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPage(0);
        }}
      />
    </>
  );
}
