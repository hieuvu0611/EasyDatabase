import { useEffect, useState } from "react";
import { Alert, CodeBlock, Spinner } from "../../shared/ds";
import { describeTable, ensureMongoDb, listForeignKeys, listIndexes } from "./objectApi";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo } from "../../shared/types";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { useTranslation } from "../../hooks/useTranslation";
import { buildCreateTableDdl } from "./ddlText";

interface DdlSource {
  cols: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
}

export function DdlShell({ object }: { object: OpenObject }) {
  const { t } = useTranslation();
  const [source, setSource] = useState<DdlSource | null>(null);
  const [error, setError] = useState("");
  const dataVersion = useWorkspaceStore((s) => s.dataVersions.get(object.id) ?? 0);

  useEffect(() => {
    setSource(null);
    setError("");
    const load = async () => {
      await ensureMongoDb({ connId: object.connId, engine: object.engine, database: object.database });
      const cols = await describeTable(object.connId, object.table, object.database);
      // Indexes and FKs only enrich the DDL; the columns alone are still a usable answer.
      const [indexes, foreignKeys] = await Promise.all([
        Promise.resolve(listIndexes(object.connId, object.table, object.database)).catch(() => []),
        Promise.resolve(listForeignKeys(object.connId, object.table, object.database)).catch(() => []),
      ]);
      setSource({ cols, indexes: indexes ?? [], foreignKeys: foreignKeys ?? [] });
    };
    load().catch((e) => setError(String(e)));
  }, [object.connId, object.table, object.engine, object.database, dataVersion]);

  if (error) {
    return (
      <div className="p-4">
        <Alert tone="destructive" details={error}>
          {t("gridLoadFailed")}
        </Alert>
      </div>
    );
  }
  if (!source) {
    return (
      <div className="p-4 flex items-center gap-2 text-muted">
        <Spinner size={16} /> {t("loadingStatus")}
      </div>
    );
  }

  const ddl = buildCreateTableDdl(object.table, source.cols, object.engine, source.indexes, source.foreignKeys);

  return (
    <div className="flex-1 min-h-0 overflow-auto p-3 flex flex-col gap-3">
      <div data-testid="ddl-approximate-banner">
        <Alert tone="info" compact>
          {t("ddlApproximateNotice")}
        </Alert>
      </div>
      <CodeBlock code={ddl} language="sql" lineNumbers title="DDL" />
    </div>
  );
}
