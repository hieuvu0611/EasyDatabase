import { useCallback, useEffect, useMemo, useState } from "react";
import { save as nativeSave } from "@tauri-apps/plugin-dialog";
import type { AuditEntry } from "../../shared/types";
import { useConnectionStore } from "../connection/connectionStore";
import { useTranslation } from "../../hooks/useTranslation";
import {
  Button,
  CodeBlock,
  EmptyState,
  EnvironmentBadge,
  ListRow,
  Pagination,
  SearchField,
  SegmentedControl,
  Select,
  Spinner,
  useToast,
} from "../../shared/ds";
import { exportAuditLog, getAuditLog, saveAuditLogFile } from "./auditApi";
import { SettingsPage } from "./SettingsSection";

const AUDIT_FETCH_LIMIT = 500;
const DEFAULT_PAGE_SIZE = 25;
const PAGE_SIZES = [25, 50, 100];
const READ_PREFIX = /^\s*(select|show|describe|desc|explain|with|use)\b/i;

type KindFilter = "all" | "read" | "write";

function kindOf(sql: string): Exclude<KindFilter, "all"> {
  return READ_PREFIX.test(sql) ? "read" : "write";
}

const CLAMP_STYLE = {
  display: "-webkit-box",
  WebkitLineClamp: 2,
  WebkitBoxOrient: "vertical",
  overflow: "hidden",
  whiteSpace: "normal",
  wordBreak: "break-all",
  fontFamily: "var(--font-mono)",
} as const;

export function AuditSettingsTab() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const savedConnections = useConnectionStore((s) => s.savedConnections);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [connId, setConnId] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [expanded, setExpanded] = useState<number | null>(null);

  useEffect(() => {
    getAuditLog(AUDIT_FETCH_LIMIT)
      .then(setEntries)
      .catch((e) => toast(`${t("failedLoadAudit")}: ${e}`, "error"))
      .finally(() => setLoading(false));
  }, [toast, t]);

  const connById = useMemo(
    () => new Map(savedConnections.map((c) => [c.id, c])),
    [savedConnections]
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => {
        if (connId && entry.conn_id !== connId) return false;
        if (kind !== "all" && kindOf(entry.sql) !== kind) return false;
        return !q || entry.sql.toLowerCase().includes(q);
      });
  }, [entries, query, connId, kind]);

  const pageRows = rows.slice((page - 1) * pageSize, page * pageSize);

  const connOptions = useMemo(
    () => [
      { value: "", label: t("stAuditAllConns") },
      ...Array.from(new Set(entries.map((e) => e.conn_id))).map((id) => ({
        value: id,
        label: connById.get(id)?.name ?? t("stAuditUnknownConn"),
      })),
    ],
    [entries, connById, t]
  );

  const resetPage = useCallback(<T,>(setter: (v: T) => void) => {
    return (v: T) => {
      setter(v);
      setPage(1);
      setExpanded(null);
    };
  }, []);

  const handleExport = async () => {
    try {
      const csv = await exportAuditLog();
      const filePath = await nativeSave({
        defaultPath: "tool_sql_audit_log.csv",
        filters: [
          { name: "CSV", extensions: ["csv"] },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      if (!filePath) return;
      await saveAuditLogFile(filePath, csv);
      const fileName = filePath.split(/[/\\]/).pop() ?? filePath;
      toast(`${t("successExport")} ${fileName}`, "success");
    } catch (e) {
      toast(`${t("exportFailed")}: ${e}`, "error");
    }
  };

  if (loading) {
    return (
      <SettingsPage title={t("auditLogTab")}>
        <EmptyState size="inline" icon={<Spinner />} title={t("loadingAuditLogs")} />
      </SettingsPage>
    );
  }

  return (
    <SettingsPage title={t("auditLogTab")} description={t("recentOperations")}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[180px] flex-1">
          <SearchField
            value={query}
            onValueChange={resetPage(setQuery)}
            placeholder={t("stAuditSearch")}
            aria-label={t("stAuditSearch")}
          />
        </div>
        <div className="w-44 shrink-0">
          <Select
            aria-label={t("stAuditConnection")}
            value={connId}
            onChange={(e) => resetPage(setConnId)(e.target.value)}
            options={connOptions}
          />
        </div>
        <div className="shrink-0">
          <SegmentedControl
            label={t("stAuditKind")}
            value={kind}
            onChange={(v) => resetPage(setKind)(v as KindFilter)}
            options={[
              { value: "all", label: t("stAuditAll") },
              { value: "read", label: t("stAuditReads") },
              { value: "write", label: t("stAuditWrites") },
            ]}
          />
        </div>
        <Button className="shrink-0" variant="secondary" icon="download" onClick={() => void handleExport()}>
          {t("exportCsvButton")}
        </Button>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          size="inline"
          icon="history"
          title={entries.length === 0 ? t("noOperationsRecorded") : t("stAuditNoMatch")}
        />
      ) : (
        <>
          <div role="listbox" aria-label={t("auditLogTab")} className="flex flex-col gap-1">
            {pageRows.map(({ entry, index }) => {
              const conn = connById.get(entry.conn_id);
              const isOpen = expanded === index;
              return (
                <div key={index}>
                  <ListRow
                    density="comfortable"
                    expanded={isOpen}
                    label={conn?.name ?? t("stAuditUnknownConn")}
                    description={<span style={CLAMP_STYLE}>{entry.sql}</span>}
                    badges={
                      conn?.advanced?.environment_tag ? (
                        <EnvironmentBadge env={conn.advanced.environment_tag} />
                      ) : null
                    }
                    meta={new Date(entry.timestamp).toLocaleString()}
                    onClick={() => setExpanded(isOpen ? null : index)}
                  />
                  {isOpen ? (
                    <div className="px-2 pb-2 pt-1">
                      <CodeBlock code={entry.sql} language="sql" title={t("sqlCol")} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <Pagination
            page={page}
            pageSize={pageSize}
            total={rows.length}
            pageSizes={PAGE_SIZES}
            onPageChange={(p) => {
              setPage(p);
              setExpanded(null);
            }}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
              setExpanded(null);
            }}
          />
        </>
      )}
    </SettingsPage>
  );
}
