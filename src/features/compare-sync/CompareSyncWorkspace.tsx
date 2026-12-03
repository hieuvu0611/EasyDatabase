import { useState, useEffect, useMemo } from "react";
import { useConnectionStore } from "../connection/connectionStore";
import {
  compareDbSchemas,
  generateSchemaSyncScript,
  compareDbTableData,
  generateDataSyncScript,
  executeSyncSql,
} from "./actions";
import { describeTable } from "../explorer/schemaApi";
import { SchemaDiffResult, TableDiff, TableDataDiff } from "../../shared/types";
import { useToast } from "../../shared/ds";
import {
  Alert,
  Button,
  EmptyState,
  EnvironmentBadge,
  FormField,
  IconButton,
  Select,
  SplitView,
  Tabs,
  type Env,
} from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { SchemaDiffTree } from "./SchemaDiffTree";
import { SchemaDiffPanel } from "./SchemaDiffPanel";
import { DataDiffPanel } from "./DataDiffPanel";
import { SyncConfirmModal } from "./SyncConfirmModal";

interface CompareSyncWorkspaceProps {
  sourceConnId?: string;
}

export function CompareSyncWorkspace({
  sourceConnId,
}: CompareSyncWorkspaceProps) {
  const { t } = useTranslation();
  const { activeConnections, savedConnections } = useConnectionStore();
  const { toast } = useToast();

  const supportedConnections = useMemo(
    () =>
      activeConnections.filter(
        (c) =>
          c.db_type === "postgres" ||
          c.db_type === "mysql" ||
          c.db_type === "mongodb" ||
          c.db_type === "redis"
      ),
    [activeConnections]
  );

  const [sourceId, setSourceId] = useState(sourceConnId || "");
  const [targetId, setTargetId] = useState("");
  const [loading, setLoading] = useState(false);
  const [schemaDiff, setSchemaDiff] = useState<SchemaDiffResult | null>(null);

  // Tree filter & Selective DDL sync states
  const [filterMode, setFilterMode] = useState<"changed" | "all">("changed");
  const [selectedTableNames, setSelectedTableNames] = useState<Set<string>>(
    new Set()
  );
  const [includeDrops, setIncludeDrops] = useState(true);
  const [ddlScript, setDdlScript] = useState("");
  const [copied, setCopied] = useState(false);

  // Table selection & data diff states
  const [selectedTable, setSelectedTable] = useState<TableDiff | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataDiff, setDataDiff] = useState<TableDataDiff | null>(null);
  const [includeDeletes, setIncludeDeletes] = useState(true);
  const [dmlScript, setDmlScript] = useState("");
  const [activeSubTab, setActiveSubTab] = useState<"schema" | "data">("schema");

  // Sync execution states
  const [syncing, setSyncing] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  useEffect(() => {
    const preferredSource =
      sourceConnId && supportedConnections.some((c) => c.id === sourceConnId)
        ? sourceConnId
        : supportedConnections[0]?.id || "";
    if (!sourceId && preferredSource) {
      setSourceId(preferredSource);
    }
    const activeSourceId = sourceId || preferredSource;
    const activeSourceConn = supportedConnections.find(
      (c) => c.id === activeSourceId
    );
    if (!targetId && supportedConnections.length > 1) {
      const sameEngine = supportedConnections.find(
        (c) =>
          c.id !== activeSourceId &&
          (!activeSourceConn || c.db_type === activeSourceConn.db_type)
      );
      const fallback = supportedConnections.find(
        (c) => c.id !== activeSourceId
      );
      const picked = sameEngine || fallback;
      if (picked) setTargetId(picked.id);
    }
  }, [sourceConnId, supportedConnections, sourceId, targetId]);

  const sourceMeta = supportedConnections.find((c) => c.id === sourceId);
  const targetMeta = supportedConnections.find((c) => c.id === targetId);
  const sourceConfig = savedConnections.find((c) => c.id === sourceId);
  const targetConfig = savedConnections.find((c) => c.id === targetId);

  const rawSourceEnv = String(sourceConfig?.advanced?.environment_tag ?? "development");
  const sourceEnv = (rawSourceEnv === "prod" ? "production" : rawSourceEnv === "dev" ? "development" : rawSourceEnv) as Env;
  const rawTargetEnv = String(targetConfig?.advanced?.environment_tag ?? "development");
  const targetEnv = (rawTargetEnv === "prod" ? "production" : rawTargetEnv === "dev" ? "development" : rawTargetEnv) as Env;
  const isTargetProduction = targetEnv === "production";

  const refreshDdlScript = async (
    diff: SchemaDiffResult,
    drops: boolean,
    checkedNames: Set<string>
  ) => {
    const sqlScript = await generateSchemaSyncScript(diff, {
      include_drops: drops,
      selected_tables: Array.from(checkedNames),
    });
    setDdlScript(sqlScript);
  };

  const handleSwap = () => {
    const temp = sourceId;
    setSourceId(targetId);
    setTargetId(temp);
    setSchemaDiff(null);
    setDdlScript("");
    setSelectedTable(null);
    setDataDiff(null);
    setDmlScript("");
  };

  const handleCompareSchemas = async () => {
    if (!sourceId || !targetId) {
      toast(t("csToastChooseBoth"), "error");
      return;
    }
    if (sourceId === targetId) {
      toast(t("csToastSameConn"), "error");
      return;
    }
    if (sourceMeta?.db_type !== targetMeta?.db_type) {
      toast(t("csToastSameEngine"), "error");
      return;
    }

    setLoading(true);
    setSelectedTable(null);
    setDataDiff(null);
    setDmlScript("");
    try {
      const diff = await compareDbSchemas(sourceId, targetId);
      setSchemaDiff(diff);

      const changedNames = new Set(
        diff.tables
          .filter((tbl) => tbl.diff_type !== "EQUAL")
          .map((tbl) => tbl.name)
      );
      setSelectedTableNames(changedNames);
      setFilterMode("changed");

      await refreshDdlScript(diff, includeDrops, changedNames);

      toast(
        t("csToastCompareDone").replace("{count}", String(changedNames.size)),
        "success"
      );
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setLoading(false);
    }
  };

  const handleToggleTableChecked = async (tableName: string) => {
    if (!schemaDiff) return;
    const next = new Set(selectedTableNames);
    if (next.has(tableName)) {
      next.delete(tableName);
    } else {
      next.add(tableName);
    }
    setSelectedTableNames(next);
    await refreshDdlScript(schemaDiff, includeDrops, next);
  };

  const handleSelectAllChanged = async (checked: boolean) => {
    if (!schemaDiff) return;
    const next = checked
      ? new Set(
          schemaDiff.tables
            .filter((tbl) => tbl.diff_type !== "EQUAL")
            .map((tbl) => tbl.name)
        )
      : new Set<string>();
    setSelectedTableNames(next);
    await refreshDdlScript(schemaDiff, includeDrops, next);
  };

  const handleToggleIncludeDrops = async (nextDrops: boolean) => {
    setIncludeDrops(nextDrops);
    if (schemaDiff) {
      await refreshDdlScript(schemaDiff, nextDrops, selectedTableNames);
    }
  };

  const handleCompareData = async (table: TableDiff) => {
    setSelectedTable(table);
    setDataDiff(null);
    setDmlScript("");

    setDataLoading(true);
    try {
      let pkCols =
        table.pk_columns && table.pk_columns.length > 0
          ? table.pk_columns
          : [];
      if (pkCols.length === 0) {
        const inspectConnId =
          table.diff_type === "DROP" ? targetId : sourceId;
        try {
          const columns = await describeTable(inspectConnId, table.name);
          pkCols = columns.filter((c) => c.is_pk).map((c) => c.name);
        } catch {
          // Fallback to engine defaults below if table inspection fails
        }
      }
      if (pkCols.length === 0) {
        if (sourceMeta?.db_type === "mongodb") {
          pkCols = ["_id"];
        } else if (sourceMeta?.db_type === "redis") {
          pkCols = ["Key"];
        }
      }

      if (pkCols.length === 0) {
        toast(t("csNoPkError").replace("{table}", table.name), "error");
        return;
      }

      const diff = await compareDbTableData(
        sourceId,
        targetId,
        table.name,
        pkCols
      );
      setDataDiff(diff);

      if (targetMeta) {
        const dml = await generateDataSyncScript(diff, targetMeta.db_type, {
          include_deletes: includeDeletes,
        });
        setDmlScript(dml);
      }
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setDataLoading(false);
    }
  };

  const handleToggleIncludeDeletes = async (nextDeletes: boolean) => {
    setIncludeDeletes(nextDeletes);
    if (dataDiff && targetMeta) {
      const dml = await generateDataSyncScript(dataDiff, targetMeta.db_type, {
        include_deletes: nextDeletes,
      });
      setDmlScript(dml);
    }
  };

  const handleSelectTable = (table: TableDiff) => {
    setSelectedTable(table);
    setDataDiff(null);
    setDmlScript("");
    if (activeSubTab === "data") {
      handleCompareData(table);
    }
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      toast(t("copiedScriptSuccess"), "info");
    } catch {
      // Clipboard API unavailable
    }
  };

  const executeSyncAction = async () => {
    const scriptToExecute = activeSubTab === "schema" ? ddlScript : dmlScript;
    if (!scriptToExecute.trim()) {
      toast(t("csToastEmptyScript"), "error");
      return;
    }

    setSyncing(true);
    try {
      await executeSyncSql(targetId, scriptToExecute);
      toast(t("csToastSyncSuccess"), "success");

      if (activeSubTab === "schema") {
        await handleCompareSchemas();
      } else if (selectedTable) {
        await handleCompareData(selectedTable);
      }
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setSyncing(false);
      setShowConfirmModal(false);
    }
  };

  const destructiveCount = useMemo(() => {
    if (!schemaDiff) return 0;
    let count = 0;
    for (const tbl of schemaDiff.tables) {
      if (!selectedTableNames.has(tbl.name)) continue;
      if (tbl.diff_type === "DROP") count++;
      for (const col of tbl.columns) {
        if (col.diff_type === "DROP") count++;
      }
      for (const idx of tbl.index_diffs ?? []) {
        if (idx.diff_type === "DROP" || idx.diff_type === "ALTER") count++;
      }
      for (const fk of tbl.fk_diffs ?? []) {
        if (fk.diff_type === "DROP" || fk.diff_type === "ALTER") count++;
      }
    }
    return count;
  }, [schemaDiff, selectedTableNames]);

  const activeScript = activeSubTab === "schema" ? ddlScript : dmlScript;
  const connectionOptions = supportedConnections.map((c) => ({
    value: c.id,
    label: `${c.name} (${c.db_type.toUpperCase()})`,
  }));
  const allEqual =
    schemaDiff !== null &&
    schemaDiff.tables.every((tbl) => tbl.diff_type === "EQUAL");

  const applySummary =
    activeSubTab === "schema"
      ? t("csApplySummarySchema").replace(
          "{count}",
          String(selectedTableNames.size)
        )
      : dataDiff
        ? t("csApplySummaryData")
            .replace("{inserts}", String(dataDiff.inserts.length))
            .replace("{updates}", String(dataDiff.updates.length))
            .replace(
              "{deletes}",
              String(includeDeletes ? dataDiff.deletes.length : 0)
            )
        : "";

  return (
    <div
      className="flex-1 flex flex-col overflow-hidden"
      style={{ background: "var(--canvas)", color: "var(--text-primary)" }}
    >
      {/* 1. Source -> Target bar */}
      <div
        className="flex flex-wrap items-end shrink-0"
        style={{
          gap: "var(--space-3)",
          padding: "var(--space-3) var(--space-4)",
          background: "var(--surface)",
          borderBottom: "1px solid var(--separator)",
        }}
      >
        <div className="flex items-end gap-2" style={{ flex: "1 1 220px", minWidth: 0 }}>
          <div className="flex-1 min-w-0">
            <FormField label={t("csSourceDbLabel")}>
              <Select
                value={sourceId}
                onChange={(e) => setSourceId(e.target.value)}
                options={connectionOptions}
                placeholder={t("csSelectSourceOption")}
              />
            </FormField>
          </div>
          {sourceMeta ? (
            <div className="min-h-[var(--control-md)] flex items-center shrink-0">
              <EnvironmentBadge env={sourceEnv} />
            </div>
          ) : null}
        </div>
        <IconButton
          icon="arrow-lr"
          label={t("csSwapTooltip")}
          onClick={handleSwap}
        />
        <div className="flex items-end gap-2" style={{ flex: "1 1 220px", minWidth: 0 }}>
          <div className="flex-1 min-w-0">
            <FormField label={t("csTargetDbLabel")}>
              <Select
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                options={connectionOptions}
                placeholder={t("csSelectTargetOption")}
              />
            </FormField>
          </div>
          {targetMeta ? (
            <div className="min-h-[var(--control-md)] flex items-center shrink-0">
              <EnvironmentBadge env={targetEnv} />
            </div>
          ) : null}
        </div>
        <Button
          variant={schemaDiff ? "secondary" : "primary"}
          icon="refresh"
          loading={loading}
          onClick={handleCompareSchemas}
          disabled={loading || !sourceId || !targetId}
          disabledReason={t("csToastChooseBoth")}
        >
          {loading ? t("csAnalyzingBtn") : t("csCompareSchemasBtn")}
        </Button>
      </div>

      {allEqual ? (
        <div style={{ padding: "var(--space-3) var(--space-4) 0" }}>
          <Alert tone="success" title={t("csFullySyncedTitle")}>
            {t("csFullySyncedDesc")}
          </Alert>
        </div>
      ) : null}

      {/* 2. Review: change list | Schema/Data */}
      <div className="flex-1 flex overflow-hidden">
        {schemaDiff === null && !loading ? (
          <div className="flex-1 flex items-center justify-center">
            <EmptyState
              icon="git-fork"
              title={t("csNoSyncScriptTitle")}
              description={t("csNoSyncScriptDesc")}
            />
          </div>
        ) : (
          <SplitView
            startWidth={300}
            start={
              <SchemaDiffTree
                loading={loading}
                schemaDiff={schemaDiff}
                selectedTable={selectedTable}
                filterMode={filterMode}
                onChangeFilterMode={setFilterMode}
                selectedTableNames={selectedTableNames}
                onToggleTableChecked={handleToggleTableChecked}
                onSelectAllChanged={handleSelectAllChanged}
                onSelectTable={handleSelectTable}
              />
            }
          >
            <div className="flex-1 flex flex-col overflow-hidden h-full">
              <div
                className="shrink-0"
                style={{
                  padding: "0 var(--space-3)",
                  borderBottom: "1px solid var(--separator)",
                }}
              >
                <Tabs
                  value={activeSubTab}
                  className="!border-b-0"
                  onChange={(v) => {
                    setActiveSubTab(v as "schema" | "data");
                    if (
                      v === "data" &&
                      selectedTable &&
                      !dataDiff &&
                      !dataLoading
                    ) {
                      handleCompareData(selectedTable);
                    }
                  }}
                  items={[
                    { value: "schema", label: t("csTabSchemaDdl"), icon: "database" },
                    { value: "data", label: t("csTabDataDml"), icon: "table" },
                  ]}
                />
              </div>

              <div
                className="flex-1 flex flex-col overflow-hidden"
                style={{ padding: "var(--space-4)" }}
              >
                {activeSubTab === "schema" ? (
                  <SchemaDiffPanel
                    hasComparison={schemaDiff !== null}
                    ddlScript={ddlScript}
                    onChangeDdlScript={setDdlScript}
                    includeDrops={includeDrops}
                    onToggleIncludeDrops={handleToggleIncludeDrops}
                    destructiveCount={destructiveCount}
                    copied={copied}
                    onCopy={handleCopy}
                  />
                ) : (
                  <DataDiffPanel
                    sourceEngine={sourceMeta?.db_type}
                    selectedTable={selectedTable}
                    dataLoading={dataLoading}
                    dataDiff={dataDiff}
                    dmlScript={dmlScript}
                    onChangeDmlScript={setDmlScript}
                    includeDeletes={includeDeletes}
                    onToggleIncludeDeletes={handleToggleIncludeDeletes}
                    copied={copied}
                    onCopy={handleCopy}
                  />
                )}
              </div>

              {/* 3. Sticky apply footer */}
              <div
                className="flex items-center justify-between shrink-0"
                style={{
                  gap: "var(--space-3)",
                  padding: "var(--space-3) var(--space-4)",
                  background: "var(--surface)",
                  borderTop: "1px solid var(--separator)",
                }}
              >
                <span className="ed-t-body" style={{ color: "var(--text-secondary)" }}>
                  {applySummary}
                </span>
                <Button
                  variant="primary"
                  icon="play"
                  loading={syncing}
                  onClick={() => setShowConfirmModal(true)}
                  disabled={syncing || activeScript.trim().length === 0}
                  disabledReason={t("csToastEmptyScript")}
                >
                  {t("csApplySyncBtn")}
                </Button>
              </div>
            </div>
          </SplitView>
        )}
      </div>

      {/* 4. Safe sync confirmation */}
      <SyncConfirmModal
        open={showConfirmModal}
        onClose={() => setShowConfirmModal(false)}
        onConfirm={executeSyncAction}
        syncing={syncing}
        activeSubTab={activeSubTab}
        sourceName={sourceMeta?.name || ""}
        targetName={targetMeta?.name || ""}
        targetEnv={targetEnv}
        isTargetProduction={isTargetProduction}
        schemaDiff={schemaDiff}
        dataDiff={dataDiff}
        destructiveCount={destructiveCount}
        includeDrops={includeDrops}
        includeDeletes={includeDeletes}
      />
    </div>
  );
}
