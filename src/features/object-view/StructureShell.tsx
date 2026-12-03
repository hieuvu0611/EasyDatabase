import { useEffect, useState, useMemo, useCallback } from "react";
import { Alert, Badge, Button, Drawer, EmptyState, KeyBadge, Spinner } from "../../shared/ds";
import { describeTable, listForeignKeys, ensureMongoDb } from "./objectApi";
import type { ColumnInfo, ForeignKeyInfo } from "../../shared/types";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { tableObject } from "../workspace/workspaceObjects";
import { RefactorModal } from "../explorer/RefactorModal";
import { useTranslation } from "../../hooks/useTranslation";
import { useRowContextMenu } from "./useRowContextMenu";
import { buildCreateTableDdl } from "./ddlText";

const HEADER_CLS = "px-3 py-2 text-left text-table font-semibold text-muted whitespace-nowrap";

export function StructureShell({ object }: { object: OpenObject }) {
  const { t } = useTranslation();
  const [cols, setCols] = useState<ColumnInfo[] | null>(null);
  const [foreignKeys, setForeignKeys] = useState<ForeignKeyInfo[] | null>(null);
  const [error, setError] = useState("");
  const [refactorColumn, setRefactorColumn] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const dataVersion = useWorkspaceStore((s) => s.dataVersions.get(object.id) ?? 0);
  const openObject = useWorkspaceStore((s) => s.openObject);
  const menu = useRowContextMenu();

  const loadData = useCallback(async () => {
    setError("");
    try {
      await ensureMongoDb(object);
      const columns = await describeTable(object.connId, object.table, object.database);
      const fks =
        object.engine === "mongodb"
          ? []
          : await listForeignKeys(object.connId, object.table, object.database);
      setCols(columns);
      setForeignKeys(fks);
    } catch (e) {
      setError(String(e));
    }
  }, [object]);

  useEffect(() => {
    setCols(null);
    setForeignKeys(null);
    void loadData();
  }, [loadData, dataVersion]);

  const fkByColumn = useMemo(() => {
    const map = new Map<string, ForeignKeyInfo>();
    for (const fk of foreignKeys ?? []) {
      for (const col of fk.columns.split(",")) map.set(col.trim(), fk);
    }
    return map;
  }, [foreignKeys]);

  const fkTarget = (fk: ForeignKeyInfo) => `${fk.referenced_table}.${fk.referenced_columns}`;
  const goToFk = (fk: ForeignKeyInfo) =>
    openObject(tableObject({ id: object.connId, db_type: object.engine }, fk.referenced_table, object.database));

  if (error) {
    return (
      <div className="p-4">
        <Alert tone="destructive" details={error}>
          {t("gridLoadFailed")}
        </Alert>
      </div>
    );
  }
  if (!cols || foreignKeys === null) {
    return (
      <div className="p-4 flex items-center gap-2 text-muted">
        <Spinner size={16} /> {t("loadingStatus")}
      </div>
    );
  }
  if (cols.length === 0) return <EmptyState title={t("noColumnsText")} />;

  const detail = cols.find((c) => c.name === selected) ?? null;
  const detailFk = detail ? fkByColumn.get(detail.name) : undefined;
  const canRename = object.engine !== "redis";

  const rowMenu = (col: ColumnInfo) => [
    ...(canRename ? [{ label: t("structureRenameColumn"), icon: "pencil", onSelect: () => setRefactorColumn(col.name) }] : []),
    { label: t("copyColumnName"), icon: "copy", onSelect: () => void navigator.clipboard?.writeText(col.name) },
    {
      label: t("copyDdlLabel"),
      icon: "copy",
      onSelect: () => void navigator.clipboard?.writeText(buildCreateTableDdl(object.table, cols, object.engine)),
    },
  ];

  return (
    <div className="flex-1 min-h-0 flex ed-drawer-host">
      <div className="flex-1 min-w-0 overflow-auto">
        <table className="w-full border-collapse">
          <thead className="sticky top-0 bg-surface z-10">
            <tr className="border-b border-separator">
              <th className={HEADER_CLS}>#</th>
              <th className={HEADER_CLS}>{t("colHeaderField")}</th>
              <th className={HEADER_CLS}>{t("colHeaderType")}</th>
              <th className={HEADER_CLS}>{t("colHeaderNullable")}</th>
              <th className={HEADER_CLS}>{t("structureHeaderKey")}</th>
            </tr>
          </thead>
          <tbody>
            {cols.map((col, i) => {
              const fk = fkByColumn.get(col.name);
              const isSelected = col.name === selected;
              return (
                <tr
                  key={col.name}
                  tabIndex={0}
                  aria-selected={isSelected}
                  onClick={() => setSelected(isSelected ? null : col.name)}
                  onKeyDown={(e) => e.key === "Enter" && setSelected(isSelected ? null : col.name)}
                  onContextMenu={(e) => menu.open(e, rowMenu(col))}
                  className={`border-b border-separator cursor-pointer hover:bg-surface-secondary ${isSelected ? "bg-selection" : ""}`}
                >
                  <td className="px-3 py-1.5 text-table text-text-tertiary tabular-nums">{i + 1}</td>
                  <td className="px-3 py-1.5 text-table text-fg font-medium">
                    <span className="flex items-center gap-1.5">
                      <span>{col.name}</span>
                      {col.is_pk && <KeyBadge kind="PK" />}
                      {fk && <KeyBadge kind="FK" />}
                    </span>
                  </td>
                  <td className="px-3 py-1.5 text-table font-mono text-fg">{col.data_type}</td>
                  <td className="px-3 py-1.5 text-table text-muted">{col.nullable ? t("valNullable") : t("structureNotNull")}</td>
                  <td className="px-3 py-1.5 text-table">
                    {col.is_pk && <Badge mono>PRIMARY KEY</Badge>}
                    {fk && (
                      <Badge mono title={fkTarget(fk)}>
                        {`→ ${fkTarget(fk)}`}
                      </Badge>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Drawer
        inline
        open={Boolean(detail)}
        onClose={() => setSelected(null)}
        title={detail?.name ?? ""}
        subtitle={detail?.data_type}
        width={300}
      >
        {detail && (
          <div className="flex flex-col gap-3">
            <dl className="m-0 grid grid-cols-[minmax(88px,auto)_1fr] items-center gap-x-3 gap-y-2.5 text-xs">
              <dt className="text-[var(--text-secondary)]">{t("colHeaderType")}</dt>
              <dd className="m-0 font-mono text-[var(--text-primary)] break-all">{detail.data_type}</dd>
              <dt className="text-[var(--text-secondary)]">{t("colHeaderNullable")}</dt>
              <dd className="m-0">
                <Badge tone={detail.nullable ? "neutral" : "warning"}>
                  {detail.nullable ? t("valNullable") : t("structureNotNull")}
                </Badge>
              </dd>
              <dt className="text-[var(--text-secondary)]">{t("structurePrimaryKey")}</dt>
              <dd className="m-0">
                {detail.is_pk ? (
                  <KeyBadge kind="PK" />
                ) : (
                  <span className="text-[var(--text-tertiary)]">—</span>
                )}
              </dd>
              {detailFk && (
                <>
                  <dt className="text-[var(--text-secondary)]">{t("structureReferences")}</dt>
                  <dd className="m-0 font-mono text-[var(--text-primary)] break-all">{fkTarget(detailFk)}</dd>
                </>
              )}
            </dl>
            {detailFk && (
              <Button size="sm" icon="external" onClick={() => goToFk(detailFk)}>
                {t("structureOpenReferenced").replace("{table}", detailFk.referenced_table)}
              </Button>
            )}
          </div>
        )}
      </Drawer>
      {menu.node}
      {refactorColumn && (
        <RefactorModal
          connId={object.connId}
          table={object.table}
          namespace={object.database}
          column={refactorColumn}
          oldName={refactorColumn}
          onClose={() => setRefactorColumn(null)}
          onSuccess={() => void loadData()}
        />
      )}
    </div>
  );
}
