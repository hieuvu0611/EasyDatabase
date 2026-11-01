import { Fragment, useEffect, useState } from "react";
import { Alert, Badge, CodeBlock, EmptyState, Icon, PanelHeader, Spinner } from "../../shared/ds";
import { listIndexes, ensureMongoDb } from "./objectApi";
import type { IndexInfo } from "../../shared/types";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { useTranslation } from "../../hooks/useTranslation";
import { indexColumns, indexDdl, isPrimaryIndex } from "./ddlText";
import { useRowContextMenu } from "./useRowContextMenu";

const HEADER_CLS = "px-3 py-2 text-left text-table font-semibold text-muted whitespace-nowrap";

export function IndexesShell({ object }: { object: OpenObject }) {
  const { t } = useTranslation();
  const [idx, setIdx] = useState<IndexInfo[] | null>(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const dataVersion = useWorkspaceStore((s) => s.dataVersions.get(object.id) ?? 0);
  const menu = useRowContextMenu();

  useEffect(() => {
    setIdx(null);
    setError("");
    ensureMongoDb({ connId: object.connId, engine: object.engine, database: object.database })
      .then(() => listIndexes(object.connId, object.table, object.database))
      .then(setIdx)
      .catch((e) => setError(String(e)));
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
  if (!idx) {
    return (
      <div className="p-4 flex items-center gap-2 text-muted">
        <Spinner size={16} /> {t("loadingStatus")}
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <PanelHeader title={t("indexesPanelTitle").replace("{n}", String(idx.length))} />
      {idx.length === 0 ? (
        <EmptyState title={t("noIndexesText")} />
      ) : (
        <div className="flex-1 overflow-auto">
          <table className="w-full border-collapse">
            <thead className="sticky top-0 bg-surface z-10">
              <tr className="border-b border-separator">
                <th className={HEADER_CLS} aria-label={t("indexesExpandColumn")} />
                <th className={HEADER_CLS}>{t("indexHeaderName")}</th>
                <th className={HEADER_CLS}>{t("indexHeaderColumns")}</th>
                <th className={HEADER_CLS}>{t("indexHeaderType")}</th>
                <th className={HEADER_CLS}>{t("indexesHeaderKind")}</th>
              </tr>
            </thead>
            <tbody>
              {idx.map((ix) => {
                const isOpen = expanded === ix.name;
                const ddl = indexDdl(object.table, ix, object.engine);
                const toggle = () => setExpanded(isOpen ? null : ix.name);
                return (
                  <Fragment key={ix.name}>
                    <tr
                      tabIndex={0}
                      aria-expanded={isOpen}
                      onClick={toggle}
                      onKeyDown={(e) => e.key === "Enter" && toggle()}
                      onContextMenu={(e) =>
                        menu.open(e, [
                          {
                            label: t("copyIndexSqlLabel"),
                            icon: "copy",
                            onSelect: () => void navigator.clipboard?.writeText(ddl),
                          },
                        ])
                      }
                      className="border-b border-separator cursor-pointer hover:bg-surface-secondary"
                    >
                      <td className="pl-3 py-1.5 w-6 text-muted">
                        <Icon name={isOpen ? "chevron-down" : "chevron-right"} size={14} />
                      </td>
                      <td className="px-3 py-1.5 text-table font-mono text-fg whitespace-nowrap">{ix.name}</td>
                      <td className="px-3 py-1.5">
                        <span className="flex flex-wrap gap-1">
                          {indexColumns(ix).map((c) => (
                            <Badge key={c} mono>
                              {c}
                            </Badge>
                          ))}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-table text-muted whitespace-nowrap">{ix.index_type}</td>
                      <td className="px-3 py-1.5 whitespace-nowrap">
                        <span className="flex gap-1">
                          {isPrimaryIndex(ix) && <Badge>{t("indexesPrimary")}</Badge>}
                          {ix.is_unique && <Badge>{t("indexesUnique")}</Badge>}
                        </span>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-separator">
                        <td />
                        <td colSpan={4} className="px-3 py-2">
                          <CodeBlock code={ddl} language="sql" />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {menu.node}
    </div>
  );
}
