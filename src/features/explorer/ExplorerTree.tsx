import { useEffect, useState, useMemo, useRef } from "react";
import { useConnectionStore } from "../connection/connectionStore";
import { loadSavedConnections, connectConnection, disconnectConnection, deleteSavedConnection } from "../connection/connectionApi";
import { MoveGroupModal, CreateGroupModal, RenameGroupModal } from "./GroupModals";
import { useTranslation } from "../../hooks/useTranslation";
import { ENGINE_META, hasDatabaseLevel } from "../connection/engineMeta";
import { listTableListing, listDatabases, clearTable, dropTable } from "./schemaApi";
import { useCatalogStore } from "../command-palette/catalogStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { tableObject, consoleObject, erObject, compareObject } from "../workspace/workspaceObjects";
import { useToast } from "../../shared/ui/Toast";
import { ImportModal } from "../object-view/ImportModal";
import { BackupModal } from "./BackupModal";
import { RestoreModal } from "./RestoreModal";
import { CheckpointModal } from "../checkpoint/CheckpointModal";
import { BackupJobsModal } from "./BackupJobsModal";
import { ExportModal, type ExportTarget } from "../export/ExportModal";
import { useBackupStore } from "../../stores/backupStore";
import { Alert, ConfirmDialog, ListRow, MenuButton, SectionLabel, Sidebar, PanelHeader, type MenuEntry } from "../../shared/ds";
import { ExplorerSearch } from "./ExplorerSearch";
import { ExplorerConnectionNode } from "./ExplorerConnectionNode";
import { ExplorerEmptyState } from "./ExplorerEmptyState";
import { CredentialMigrationAlert } from "./CredentialMigrationAlert";
import { useExplorerGroups } from "./useExplorerGroups";
import type { ExplorerActions } from "./explorerTypes";
import type { ConnectionConfig, TableInfo, TableListing, DbType } from "../../shared/types";

const SIDEBAR_STYLE = { width: "100%", minWidth: 0, maxWidth: "none", borderRight: "none", flex: 1, minHeight: 0, padding: 0, gap: 0 } as const;
const EXPLORER_HEAD_STYLE = { height: 36, minHeight: 36, padding: "0 8px 0 12px", background: "var(--canvas)" } as const;
const EXPLORER_SEARCH_STYLE = { height: 44, minHeight: 44, padding: "0 8px", display: "flex", alignItems: "center", borderBottom: "1px solid var(--separator)", background: "var(--surface)", flexShrink: 0 } as const;

interface PendingTableAction {
  type: "clear" | "drop";
  objId: string;
  connId: string;
  engine: string;
  tableName: string;
  db?: string;
}

interface ExplorerTreeProps {
  onEdit?: (config: ConnectionConfig) => void;
  onNewConnection?: () => void;
  onOpenPalette?: () => void;
}

export function ExplorerTree({ onEdit, onNewConnection, onOpenPalette }: ExplorerTreeProps) {
  const {
    savedConnections, activeConnections, setSavedConnections,
    addActiveConnection, removeActiveConnection, removeSavedConnection, setActiveConnectionId,
  } = useConnectionStore();
  const { t } = useTranslation();
  const { toast } = useToast();
  const openObject = useWorkspaceStore((s) => s.openObject);
  const activeObjectId = useWorkspaceStore((s) => s.activeObjectId);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const credentialMigrationDeferred = useConnectionStore((s) => s.credentialMigrationDeferred);
  const [tables, setTables] = useState<Record<string, TableInfo[]>>({});
  const [truncatedKeys, setTruncatedKeys] = useState<Set<string>>(new Set());
  const [tablesBusy, setTablesBusy] = useState<string | null>(null);
  // Databases per connection (Mongo/Redis/Postgres schemas); their tables live in `tables` under "connId:db".
  const [databases, setDatabases] = useState<Record<string, string[]>>({});
  const [openDbs, setOpenDbs] = useState<Set<string>>(new Set());
  const [dbBusy, setDbBusy] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ConnectionConfig | null>(null);
  const [debouncedFilter, setDebouncedFilter] = useState("");
  const [connectionErrors, setConnectionErrors] = useState<Record<string, string>>({});
  const [importTarget, setImportTarget] = useState<{ connId: string; table: string; db?: string; engine?: string } | null>(null);
  const [backupTarget, setBackupTarget] = useState<{ connId: string; dbName?: string; engine: string } | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<{ connId: string; dbName?: string; engine: string } | null>(null);
  const [checkpointTarget, setCheckpointTarget] = useState<{ connId: string; namespace: string; engine: string } | null>(null);
  const [showBackupsList, setShowBackupsList] = useState(false);
  const [exportTarget, setExportTarget] = useState<ExportTarget | null>(null);
  const [pendingTableAction, setPendingTableAction] = useState<PendingTableAction | null>(null);
  const runningJobsCount = useBackupStore((s) => s.jobs.filter((j) => j.status === "running").length);

  const setConnError = (id: string, message?: string) =>
    setConnectionErrors((prev) => {
      const next = { ...prev };
      if (message === undefined) delete next[id];
      else next[id] = message;
      return next;
    });

  const isActive = (id: string) => activeConnections.some((c) => c.id === id);

  const storeListing = (key: string, listing: TableListing) => {
    setTables((prev) => ({ ...prev, [key]: listing.tables }));
    setTruncatedKeys((prev) => {
      if (prev.has(key) === listing.truncated) return prev;
      const next = new Set(prev);
      if (listing.truncated) next.add(key); else next.delete(key);
      return next;
    });
  };

  /** Open the export dialog for a namespace's tables, loading them if the node was never expanded. */
  const openExport = async (connId: string, namespace: string | undefined, initialTable?: string) => {
    const key = namespace ? `${connId}:${namespace}` : connId;
    try {
      let list = tables[key];
      if (!list) {
        const listing = await (namespace ? listTableListing(connId, namespace) : listTableListing(connId));
        storeListing(key, listing);
        list = listing.tables;
      }
      const names = list.map((tbl) => tbl.name);
      const engine = savedConnections.find((c) => c.id === connId)?.db_type;
      const supportsSql = engine ? ENGINE_META[engine].supportsSqlExport : false;
      setExportTarget({ connId, namespace, tables: names, initialSelection: initialTable ? [initialTable] : names, supportsSql });
    } catch (e) {
      toast(`${t("exportLoadTablesFailed")}: ${e}`, "error");
    }
  };

  const runTableAction = async (
    p: PendingTableAction,
    exec: (connId: string, table: string, namespace?: string) => Promise<void>,
    okKey: "exToastCleared" | "exToastDropped",
    failKey: "exToastClearFailed" | "exToastDropFailed",
    afterRun: () => void,
  ) => {
    try {
      const ns = hasDatabaseLevel(p.engine) && p.db ? p.db : undefined;
      setBusyId(`${p.connId}:${p.tableName}`);
      await exec(p.connId, p.tableName, ns);
      toast(t(okKey).replace("{name}", p.tableName), "success");
      afterRun();
    } catch (e) {
      toast(`${t(failKey)}: ${e}`, "error");
    } finally {
      setBusyId(null);
    }
  };

  const refreshAfterRemoval = (p: PendingTableAction) => {
    useCatalogStore.getState().evict(p.connId);
    if (p.db) refreshDb(p.connId, p.db);
    else void loadTablesForConn(p.connId, true);
  };

  const confirmTableAction = (p: PendingTableAction) => {
    if (p.type === "clear") {
      void runTableAction(p, clearTable, "exToastCleared", "exToastClearFailed", () => {
        useWorkspaceStore.getState().bumpDataVersion(tableObject({ id: p.connId, db_type: p.engine as DbType }, p.tableName, p.db).id);
        if (p.engine === "redis") refreshAfterRemoval(p);
      });
    } else {
      void runTableAction(p, dropTable, "exToastDropped", "exToastDropFailed", () => refreshAfterRemoval(p));
    }
    setPendingTableAction(null);
  };

  const filteredConnections = useMemo(() => {
    if (!debouncedFilter.trim()) return savedConnections;
    const q = debouncedFilter.toLowerCase();
    return savedConnections.filter((c) => {
      if (c.name.toLowerCase().includes(q)) return true;
      const connTables = Object.entries(tables).filter(([k]) => k === c.id || k.startsWith(`${c.id}:`));
      return connTables.some(([, tblList]) => tblList.some((tbl) => tbl.name.toLowerCase().includes(q)));
    });
  }, [savedConnections, debouncedFilter, tables]);

  const groups = useExplorerGroups(savedConnections, filteredConnections, debouncedFilter);

  useEffect(() => {
    loadSavedConnections().then(setSavedConnections).catch((e) => setLoadError(String(e)));
  }, [setSavedConnections]);

  const toggle = (id: string) => setOpen((prev) => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const loadTablesForConn = async (id: string, force = false) => {
    if (!force && tables[id]) return;
    setTablesBusy(id);
    try {
      storeListing(id, await listTableListing(id));
    } catch (e) {
      setConnError(id, String(e));
    } finally {
      setTablesBusy(null);
    }
  };

  const loadDatabasesForConn = async (id: string, force = false) => {
    if (!force && databases[id]) return;
    setTablesBusy(id);
    try {
      const list = await listDatabases(id);
      setDatabases((prev) => ({ ...prev, [id]: list }));
    } catch (e) {
      setConnError(id, String(e));
    } finally {
      setTablesBusy(null);
    }
  };

  // Mongo/Redis/Postgres get a Server > Database > Table hierarchy; MySQL keeps the flat Connection > Table list.
  const loadChildrenForConn = (conn: ConnectionConfig, force = false) =>
    hasDatabaseLevel(conn.db_type) ? loadDatabasesForConn(conn.id, force) : loadTablesForConn(conn.id, force);

  const handleConnect = async (id: string) => {
    const config = savedConnections.find((c) => c.id === id);
    if (!config) return;
    setBusyId(id);
    setConnError(id);
    try {
      const meta = await connectConnection(config);
      addActiveConnection(meta);
      setActiveConnectionId(meta.id);
      setTables((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== id && !k.startsWith(`${id}:`))));
      setDatabases((prev) => { const n = { ...prev }; delete n[id]; return n; });
      setOpen((prev) => new Set(prev).add(id));
      await loadChildrenForConn(config);
    } catch (e) {
      setConnError(id, String(e));
    } finally {
      setBusyId(null);
    }
  };

  const expandConn = (conn: ConnectionConfig) => {
    const willOpen = !open.has(conn.id);
    toggle(conn.id);
    if (willOpen) void loadChildrenForConn(conn);
  };

  const loadCollectionsForDb = async (connId: string, db: string) => {
    const key = `${connId}:${db}`;
    setDbBusy(key);
    try {
      storeListing(key, await listTableListing(connId, db));
    } catch (e) {
      setConnError(connId, String(e));
    } finally {
      setDbBusy(null);
    }
  };

  const toggleDb = async (connId: string, db: string) => {
    const key = `${connId}:${db}`;
    const willOpen = !openDbs.has(key);
    setOpenDbs((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key); else n.add(key);
      return n;
    });
    if (!willOpen || tables[key]) return;
    await loadCollectionsForDb(connId, db);
  };

  const refreshConn = (conn: ConnectionConfig) => {
    setTables((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== conn.id && !k.startsWith(`${conn.id}:`))));
    setDatabases((prev) => { const n = { ...prev }; delete n[conn.id]; return n; });
    setOpenDbs((prev) => new Set([...prev].filter((k) => !k.startsWith(`${conn.id}:`))));
    void loadChildrenForConn(conn, true);
  };

  const refreshDb = (connId: string, db: string) => {
    setTables((prev) => { const n = { ...prev }; delete n[`${connId}:${db}`]; return n; });
    void loadCollectionsForDb(connId, db);
  };

  const refreshAllConnections = () => {
    loadSavedConnections().then((list) => { setSavedConnections(list); setLoadError(""); }).catch((err) => setLoadError(String(err)));
    savedConnections.forEach((conn) => {
      if (isActive(conn.id) && open.has(conn.id)) refreshConn(conn);
    });
  };

  const handleRefreshExplorerRef = useRef<(e?: Event) => void>(() => {});
  handleRefreshExplorerRef.current = (e?: Event) => {
    const targetConnId = (e as CustomEvent<{ connId?: string }> | undefined)?.detail?.connId;
    if (!targetConnId) { refreshAllConnections(); return; }
    const conn = savedConnections.find((c) => c.id === targetConnId);
    if (conn) refreshConn(conn);
  };

  useEffect(() => {
    const listener = (e: Event) => handleRefreshExplorerRef.current(e);
    window.addEventListener("refresh-explorer", listener);
    return () => window.removeEventListener("refresh-explorer", listener);
  }, []);

  const openNamespaced = (connId: string, engine: string, db: string, table: string) => {
    openObject(tableObject({ id: connId, db_type: engine as DbType }, table, db));
  };

  const handleDisconnect = async (id: string) => {
    setBusyId(id);
    setConnError(id);
    try {
      await disconnectConnection(id);
      removeActiveConnection(id);
    } catch (e) {
      setConnError(id, String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (conn: ConnectionConfig) => {
    setPendingDelete(null);
    setConnError(conn.id);
    try {
      if (isActive(conn.id)) { await disconnectConnection(conn.id); removeActiveConnection(conn.id); }
      await deleteSavedConnection(conn.id);
      removeSavedConnection(conn.id);
    } catch (e) {
      setConnError(conn.id, String(e));
    }
  };

  // Row actions are read through a ref so the object (and every memoised table row) stays referentially stable.
  const latestActions = useRef<ExplorerActions>(null as unknown as ExplorerActions);
  latestActions.current = {
    toggleConn: expandConn,
    connect: (id) => void handleConnect(id),
    disconnect: (id) => void handleDisconnect(id),
    edit: onEdit,
    moveToGroup: groups.setMoveTargetConn,
    requestDelete: setPendingDelete,
    refreshConn,
    refreshDb,
    toggleDb: (connId, db) => void toggleDb(connId, db),
    openConsole: (conn, db) => openObject(consoleObject(conn, `${t("consoleTabPrefix")}: ${db ?? conn.name}`, db)),
    openEr: (conn, db) => openObject(erObject(conn, `${t("erDiagramTabPrefix")}: ${db ?? conn.name}`, db, !db && conn.db_type === "mysql" ? conn.database : undefined)),
    openCompare: (conn) => openObject(compareObject(conn, `${t("compareSyncTabPrefix")}: ${conn.name}`)),
    openTable: (connId, engine, tableName, db) => {
      if (engine === "redis") void openNamespaced(connId, engine, db || "0", tableName);
      else if (engine === "mongodb" || (engine === "postgres" && db)) void openNamespaced(connId, engine, db || "default", tableName);
      else openObject(tableObject({ id: connId, db_type: engine as DbType }, tableName, db));
    },
    copyName: (name, kind) => {
      void navigator.clipboard.writeText(name);
      toast(kind === "database" ? t("exToastCopiedDb") : t("copiedNameSuccess"), "success");
    },
    exportData: (connId, namespace, initialTable) => void openExport(connId, namespace, initialTable),
    importData: (connId, table, db, engine) => setImportTarget({ connId, table, db, engine }),
    backup: (connId, engine, dbName) => setBackupTarget({ connId, engine, dbName }),
    restore: (connId, engine, dbName) => setRestoreTarget({ connId, engine, dbName }),
    checkpoints: (connId, engine, namespace) => setCheckpointTarget({ connId, engine, namespace }),
    clearTable: (objId, connId, engine, tableName, db) => setPendingTableAction({ type: "clear", objId, connId, engine, tableName, db }),
    dropTable: (objId, connId, engine, tableName, db) => setPendingTableAction({ type: "drop", objId, connId, engine, tableName, db }),
  };
  const actions = useMemo<ExplorerActions>(() => {
    const call = <K extends keyof ExplorerActions>(key: K) =>
      ((...args: unknown[]) => (latestActions.current[key] as ((...a: unknown[]) => unknown) | undefined)?.(...args)) as ExplorerActions[K];
    const keys = Object.keys(latestActions.current) as Array<keyof ExplorerActions>;
    return Object.fromEntries(keys.map((k) => [k, call(k)])) as unknown as ExplorerActions;
  }, []);

  const renderConnection = (conn: ConnectionConfig, baseDepth: number) => (
    <ExplorerConnectionNode
      key={conn.id}
      conn={conn}
      baseDepth={baseDepth}
      actions={actions}
      onDismissError={setConnError}
      state={{
        isActive: isActive(conn.id),
        isOpen: open.has(conn.id),
        isBusy: busyId === conn.id,
        error: connectionErrors[conn.id],
        isLoadingChildren: tablesBusy === conn.id,
        databases: databases[conn.id],
        tables, truncatedKeys, openDbs, dbBusy, activeObjectId,
      }}
    />
  );

  const { grouped } = groups;
  const hasGroups = grouped.groups.length > 0;
  const pendingEnvIsProduction = pendingTableAction
    ? savedConnections.find((c) => c.id === pendingTableAction.connId)?.advanced?.environment_tag === "production"
    : false;
  const pendingDropLabel = pendingTableAction?.engine === "redis" ? t("deleteKeyAction") : pendingTableAction?.engine === "mongodb" ? t("dropCollectionAction") : t("dropTableAction");
  const groupMenu = (name: string): MenuEntry[] => [
    { label: t("renameGroup"), icon: "pencil", onSelect: () => groups.setRenameGroupTarget(name) },
    { label: t("deleteGroup"), icon: "trash", danger: true, onSelect: () => groups.setDeleteGroupTarget(name) },
  ];

  const firstActive = activeConnections[0];
  const openFirstConsole = () => {
    const conn = firstActive && savedConnections.find((c) => c.id === firstActive.id);
    if (conn) openObject(consoleObject(conn, `${t("consoleTabPrefix")}: ${conn.name}`));
  };

  return (
    <Sidebar label={t("dbExplorerTitle")} style={SIDEBAR_STYLE}>
      <PanelHeader
        title={t("exConnectionsTitle")}
        maxActions={2}
        style={EXPLORER_HEAD_STYLE}
        actions={[
          { icon: "plus", label: t("exNewConnection"), onSelect: onNewConnection },
          { icon: "refresh", label: t("exRefreshAll"), onSelect: refreshAllConnections },
          ...(savedConnections.length > 0 ? [{ icon: "folder-plus", label: t("newGroup"), onSelect: () => groups.setShowCreateGroupModal(true) }] : []),
          { icon: "download", label: runningJobsCount > 0 ? t("exBackupsRunning").replace("{count}", String(runningJobsCount)) : t("backupsAction"), onSelect: () => setShowBackupsList(true) },
        ]}
      />

      {savedConnections.length > 0 && (
        <div style={EXPLORER_SEARCH_STYLE}>
          <ExplorerSearch label={t("filterConnectionsPlaceholder")} initialValue={debouncedFilter} onFilterChange={setDebouncedFilter} />
        </div>
      )}

      {(credentialMigrationDeferred || loadError) && (
        <div style={{ padding: "8px 8px 0", display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
          <CredentialMigrationAlert deferred={credentialMigrationDeferred} />
          {loadError && <Alert tone="destructive" compact title={t("exLoadFailedTitle")} details={loadError} />}
        </div>
      )}

      <div role="tree" aria-label={t("exConnectionsTitle")} className="flex-1 overflow-y-auto min-h-0" style={{ padding: "6px 8px 8px" }}>
        {!loadError && savedConnections.length === 0 && (
          <ExplorerEmptyState hasActiveConnection={Boolean(firstActive)} onNewConnection={onNewConnection} onOpenConsole={openFirstConsole} onOpenPalette={onOpenPalette} />
        )}
        {!loadError && savedConnections.length > 0 && filteredConnections.length === 0 && (
          <div className="ed-t-caption" style={{ padding: 12, color: "var(--text-secondary)" }}>{t("noMatches")}</div>
        )}

        {grouped.groups.map((grp) => {
          const isCollapsed = groups.collapsedGroups.has(grp.name);
          const menu = groupMenu(grp.name);
          return (
            <div key={grp.name} role="group">
              <ListRow
                role="treeitem"
                expanded={!isCollapsed}
                leading="folder"
                label={grp.name}
                meta={grp.connections.length}
                contextMenu={menu}
                actions={<MenuButton items={menu} icon="more-h" label={t("grpGroupMenuLabel")} />}
                onClick={() => groups.toggleGroup(grp.name)}
              />
              {!isCollapsed && (grp.connections.length === 0
                ? <div className="ed-t-caption" style={{ padding: "4px 8px 4px 36px", color: "var(--text-secondary)" }}>{t("emptyGroup")}</div>
                : grp.connections.map((c) => renderConnection(c, 1)))}
            </div>
          );
        })}

        {grouped.ungrouped.length > 0 && (
          <div role="group">
            {hasGroups && <SectionLabel count={grouped.ungrouped.length}>{t("ungroupedLabel")}</SectionLabel>}
            {grouped.ungrouped.map((c) => renderConnection(c, 0))}
          </div>
        )}
      </div>

      {importTarget && (
        <ImportModal
          connId={importTarget.connId}
          table={importTarget.table}
          database={importTarget.db}
          engine={importTarget.engine as DbType | undefined}
          onClose={() => setImportTarget(null)}
          onSuccess={() => {
            const objId = tableObject({ id: importTarget.connId, db_type: (importTarget.engine || "postgres") as DbType }, importTarget.table, importTarget.db).id;
            useWorkspaceStore.getState().bumpDataVersion(objId);
          }}
        />
      )}
      {backupTarget && <BackupModal {...backupTarget} onClose={() => setBackupTarget(null)} onSuccess={() => {}} />}
      {restoreTarget && <RestoreModal {...restoreTarget} onClose={() => setRestoreTarget(null)} onSuccess={() => {}} />}
      {checkpointTarget && <CheckpointModal {...checkpointTarget} onClose={() => setCheckpointTarget(null)} />}
      {exportTarget && <ExportModal {...exportTarget} onClose={() => setExportTarget(null)} />}
      {showBackupsList && <BackupJobsModal onClose={() => setShowBackupsList(false)} />}
      {groups.moveTargetConn && (
        <MoveGroupModal conn={groups.moveTargetConn} existingGroups={groups.existingGroupNames} onClose={() => groups.setMoveTargetConn(null)} onMove={groups.moveConnection} />
      )}
      {groups.showCreateGroupModal && (
        <CreateGroupModal savedConnections={savedConnections} onClose={() => groups.setShowCreateGroupModal(false)} onCreate={groups.createGroup} />
      )}
      {groups.renameGroupTarget && (
        <RenameGroupModal oldName={groups.renameGroupTarget} onClose={() => groups.setRenameGroupTarget(null)} onRename={groups.renameGroup} />
      )}

      {pendingDelete && (
        <ConfirmDialog
          open
          title={t("exDeleteConnTitle").replace("{name}", pendingDelete.name)}
          subtitle={t("exDeleteConnDesc")}
          impact={[
            { label: t("exImpactSaved"), value: pendingDelete.name, tone: "destructive" },
            ...(isActive(pendingDelete.id) ? [{ label: t("exImpactDisconnect"), value: "1", tone: "warning" as const }] : []),
          ]}
          confirmLabel={t("deleteAction")}
          cancelLabel={t("cancelButton")}
          confirmText={pendingDelete.advanced?.environment_tag === "production" ? pendingDelete.name : undefined}
          onConfirm={() => void handleDelete(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
        />
      )}
      {pendingTableAction && (
        <ConfirmDialog
          open
          title={(pendingTableAction.type === "clear" ? t("exClearTableTitle") : t("exDropTableTitle")).replace("{name}", pendingTableAction.tableName)}
          subtitle={t("exTableActionDesc")}
          confirmLabel={pendingTableAction.type === "clear" ? t("clearDataAction") : pendingDropLabel}
          cancelLabel={t("cancelButton")}
          confirmText={pendingEnvIsProduction ? pendingTableAction.tableName : undefined}
          onConfirm={() => confirmTableAction(pendingTableAction)}
          onCancel={() => setPendingTableAction(null)}
        />
      )}
      {groups.deleteGroupTarget && (
        <ConfirmDialog
          open
          title={t("grpDeleteTitle").replace("{name}", groups.deleteGroupTarget)}
          subtitle={t("grpDeleteBody")}
          confirmLabel={t("deleteGroup")}
          cancelLabel={t("cancelButton")}
          onConfirm={() => void groups.deleteGroup(groups.deleteGroupTarget!)}
          onCancel={() => groups.setDeleteGroupTarget(null)}
        />
      )}
    </Sidebar>
  );
}
