import { useMemo } from "react";
import { Alert, EngineBadge, EnvironmentBadge, ListRow, MenuButton, Spinner } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { toDsEngine } from "../connection/engineMeta";
import { hasDatabaseLevel } from "./explorerQueries";
import { buildConnectionMenu, buildDatabaseMenu } from "./explorerMenus";
import { ExplorerTableRow } from "./ExplorerTableRow";
import type { ExplorerActions, ExplorerNodeState } from "./explorerTypes";
import type { ConnectionConfig } from "../../shared/types";
import type { TranslationKey } from "../../lib/i18n/mapping";

const DOT_SIZE = 8;

function StatusDot({ tone, label }: { tone: "success" | "idle" | "destructive"; label: string }) {
  const color = tone === "success" ? "var(--success)" : tone === "destructive" ? "var(--destructive)" : "var(--text-tertiary)";
  return (
    <span className="ed-dot" role="img" aria-label={label} title={label} style={{ background: color, width: DOT_SIZE, height: DOT_SIZE, borderRadius: "50%", display: "inline-block" }} />
  );
}

function ChildNote({ depth, children }: { depth: number; children: React.ReactNode }) {
  return (
    <div className="ed-t-caption" style={{ paddingLeft: 8 + depth * 14 + 22, minHeight: 24, display: "flex", alignItems: "center", gap: 6, color: "var(--text-secondary)" }}>
      {children}
    </div>
  );
}

interface Props {
  conn: ConnectionConfig;
  baseDepth: number;
  state: ExplorerNodeState;
  actions: ExplorerActions;
  onDismissError: (id: string) => void;
}

export function ExplorerConnectionNode({ conn, baseDepth, state, actions, onDismissError }: Props) {
  const { t } = useTranslation();
  const { isActive, isOpen, isBusy, error, isLoadingChildren, databases, tables, truncatedKeys, openDbs, dbBusy, activeObjectId } = state;
  const env = conn.advanced?.environment_tag ?? "development";
  const menu = useMemo(() => buildConnectionMenu(conn, isActive, actions, t), [conn, isActive, actions, t]);
  const hasDbLevel = hasDatabaseLevel(conn.db_type);
  const emptyDbKey: TranslationKey = conn.db_type === "postgres" ? "noSchemas" : "noDatabases";
  const emptyTableKey: TranslationKey = conn.db_type === "postgres" ? "noTables" : conn.db_type === "redis" ? "noKeys" : "noCollections";
  const tone = error ? "destructive" : isActive ? "success" : "idle";
  const statusLabel = error ? t("exStatusFailed") : isActive ? t("exStatusConnected") : t("exStatusIdle");

  const renderTables = (key: string, depth: number, db?: string) =>
    (tables[key]?.length ?? 0) === 0 ? (
      <ChildNote depth={depth}>{t(emptyTableKey)}</ChildNote>
    ) : (
      <>
        {renderTableRows(key, depth, db)}
        {truncatedKeys.has(key) && (
          <ChildNote depth={depth}>{t("exListTruncated").replace("{count}", String(tables[key]!.length))}</ChildNote>
        )}
      </>
    );

  const renderTableRows = (key: string, depth: number, db?: string) =>
      tables[key]!.map((tbl) => {
        const objId = db ? `${conn.id}:${db}:${tbl.name}` : `${conn.id}:${tbl.name}`;
        return (
          <ExplorerTableRow
            key={objId}
            objId={objId}
            connId={conn.id}
            db={db}
            tableName={tbl.name}
            engine={conn.db_type}
            depth={depth}
            isSelected={activeObjectId === objId}
            actions={actions}
          />
        );
      });

  const loading = <ChildNote depth={baseDepth + 1}><Spinner size={14} /> {t("exLoadingChildren")}</ChildNote>;

  return (
    <div role="group">
      <ListRow
        role="treeitem"
        depth={baseDepth}
        density="comfortable"
        expanded={isActive ? isOpen : undefined}
        leading={<StatusDot tone={tone} label={statusLabel} />}
        label={conn.name}
        badges={
          <>
            <EngineBadge engine={toDsEngine(conn.db_type)} hideLabel />
            <EnvironmentBadge env={env} />
          </>
        }
        warning={error ? t("exStatusFailed") : undefined}
        meta={isBusy ? <Spinner size={14} /> : undefined}
        contextMenu={menu}
        actions={<MenuButton items={menu} icon="more-h" label={t("dsActions")} />}
        onClick={() => (isActive ? actions.toggleConn(conn) : actions.connect(conn.id))}
        onDoubleClick={(e) => { e.stopPropagation(); actions.edit?.(conn); }}
      />
      {error ? (
        <div style={{ padding: "2px 8px 4px" }}>
          <Alert tone="destructive" compact title={t("exStatusFailed")} details={error} onDismiss={() => onDismissError(conn.id)} />
        </div>
      ) : null}

      {isActive && isOpen && hasDbLevel && (
        isLoadingChildren ? loading : (databases?.length ?? 0) === 0 ? (
          <ChildNote depth={baseDepth + 1}>{t(emptyDbKey)}</ChildNote>
        ) : (
          databases!.map((db) => {
            const dbKey = `${conn.id}:${db}`;
            const dbOpen = openDbs.has(dbKey);
            const dbMenu = buildDatabaseMenu(conn, db, actions, t);
            return (
              <div key={dbKey} role="group">
                <ListRow
                  role="treeitem"
                  depth={baseDepth + 1}
                  expanded={dbOpen}
                  leading="database"
                  label={db}
                  contextMenu={dbMenu}
                  actions={<MenuButton items={dbMenu} icon="more-h" label={t("dsActions")} />}
                  onClick={() => actions.toggleDb(conn.id, db)}
                />
                {dbOpen && (dbBusy === dbKey ? <ChildNote depth={baseDepth + 2}><Spinner size={14} /> {t("exLoadingChildren")}</ChildNote> : renderTables(dbKey, baseDepth + 2, db))}
              </div>
            );
          })
        )
      )}

      {isActive && isOpen && !hasDbLevel && (isLoadingChildren ? loading : renderTables(conn.id, baseDepth + 1))}
    </div>
  );
}
