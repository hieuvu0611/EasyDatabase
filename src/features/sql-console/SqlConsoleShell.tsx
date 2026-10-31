import { useState, useCallback, useRef, useEffect, useMemo, type PointerEvent } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { sql, PostgreSQL } from "@codemirror/lang-sql";
import { oneDark } from "@codemirror/theme-one-dark";
import { Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { bracketMatching } from "@codemirror/language";
import { autocompletion } from "@codemirror/autocomplete";
import { linter, setDiagnostics } from "@codemirror/lint";
import { format } from "sql-formatter";
import { cancelConsoleQuery, runConsoleQuery } from "./consoleQueryApi";
import { runReadOnlyQuery } from "../explorer/schemaApi";
import { useExportResults } from "./useExportResults";
import { consoleConnectionMismatch } from "../workspace/receipts";
import { registerUnsavedWork } from "../workspace/unsavedWork";
import { useTranslation } from "../../hooks/useTranslation";
import { listDatabases, describeSchema } from "../explorer/schemaApi";
import { QueryTabsBar, type QueryTab } from "./QueryTabsBar";
import { nextQueryTitle } from "./queryTabTitle";
import { useTabHandlers } from "./useTabHandlers";
import { useConnectionStore } from "../connection/connectionStore";
import { useThemeStore } from "../../stores/themeStore";
import { useViewStore } from "../../stores/viewStore";
import { useWorkspaceStore, type ConsoleRunReceipt } from "../../stores/workspaceStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { editorFontPx } from "../../shared/ui/applyFontSettings";
import { useToast } from "../../shared/ui/Toast";
import type { Env } from "../../shared/ds";
import type { QueryResult, TableInfo } from "../../shared/types";
import { ConsoleToolbar, AiPromptBar, type SidePanelTab } from "./ConsoleToolbar";
import { ConsoleResults, type BottomTab } from "./ConsoleResults";
import { ConsoleInsights } from "./ConsoleInsights";
import { ConsoleSidePanel } from "./ConsoleSidePanel";
import { DmlSafetyDialog } from "./DmlSafetyDialog";
import { unsafeMongoDml, unsafeSqlDml } from "./dmlSafety";
import { useConsoleAi } from "./useConsoleAi";
import { useSchemaCompletions, type SchemaCache } from "./useSchemaCompletions";
import { parseErrorLocation, type ErrorRange } from "./errorLocation";
import {
  CM_BASIC_SETUP,
  MAX_FORMAT_QUERY_LENGTH,
  MAX_LINT_DOC_LENGTH,
  extractStatementsFromDoc,
  mqlLanguage,
  pickQueryToRun,
  persistTabsToStorage,
  sqlLinter,
} from "./editorSupport";

export { extractStatementsFromDoc, sqlLinter };
export type { DocStatement } from "./editorSupport";

const DEFAULT_RESULTS_HEIGHT = 280;
const MIN_RESULTS_HEIGHT = 120;
const MAX_RESULTS_HEIGHT = 640;

export function SqlConsoleShell({ connId: initialConnId, objectId }: { connId?: string; objectId?: string }) {
  const { t } = useTranslation();
  const { activeConnections, activeConnectionId, savedConnections } = useConnectionStore();
  const { toast } = useToast();
  const [connId, setConnId] = useState<string>(initialConnId || activeConnectionId || "");

  const [safetyCheck, setSafetyCheck] = useState<{
    isOpen: boolean;
    isProd: boolean;
    actionType: string;
    pendingQuery: string;
    pendingRunAll?: boolean;
  }>({
    isOpen: false,
    isProd: false,
    actionType: "",
    pendingQuery: "",
    pendingRunAll: undefined,
  });
  const pref = useThemeStore((s) => s.pref);
  const isDark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const pushHistory = useViewStore((s) => s.pushHistory);
  const settings = useSettingsStore((s) => s.settings);
  const editorFontSize = editorFontPx(settings.editor_font_size, settings.ui_zoom);
  const editorFontFamily = settings.editor_font_family;

  // Get connection type for syntax highlighting
  const currentConnection = activeConnections.find((c) => c.id === connId);
  const isMongoConnection = currentConnection?.db_type === "mongodb";
  const isRedisConnection = currentConnection?.db_type === "redis";
  const isMysqlConnection = currentConnection?.db_type === "mysql";
  const openObj = useWorkspaceStore((s) =>
    objectId ? s.openObjects.find((o) => o.id === objectId) : undefined
  );
  // MongoDB console db context (scoped per console tab, passed explicitly per operation)
  const [mongoDbs, setMongoDbs] = useState<string[]>([]);
  const [mongoDb, setMongoDb] = useState(() => openObj?.database ?? "");
  const effectiveNamespace =
    (isMongoConnection && mongoDb.trim() ? mongoDb.trim() : openObj?.database?.trim()) ||
    undefined;

  const [schemaCache, setSchemaCache] = useState<SchemaCache>({
    tables: [],
    tableColumns: new Map(),
    timestamp: 0,
  });

  const [bypassSafety, setBypassSafety] = useState(false);
  const isSwappingConn = useRef(false);

  // Tabs state
  const [tabs, setTabs] = useState<QueryTab[]>([]);
  const [activeTabId, setActiveTabId] = useState("");

  const initializeDefaultTabs = useCallback((targetConnId: string) => {
    const conn = useConnectionStore.getState().activeConnections.find((c) => c.id === targetConnId);
    const defaultQuery = conn?.db_type === "mongodb" ? "db.collection.find({})" : "SELECT 1;";
    const defaultTabs = [
      { id: "tab-1", title: "Query 1", query: defaultQuery, isModified: false }
    ];
    tabsRef.current = defaultTabs;
    activeTabIdRef.current = "tab-1";
    setTabs(defaultTabs);
    setActiveTabId("tab-1");
  }, []);

  // Pick a connection only when none was given (e.g. connections still loading).
  useEffect(() => {
    if (connId) return;
    const fallback = initialConnId || activeConnectionId || activeConnections[0]?.id || "";
    if (fallback) setConnId(fallback);
  }, [connId, initialConnId, activeConnectionId, activeConnections]);

  // Restore saved tabs ONLY when THIS console's target connection/object changes.
  const storageScope = objectId || connId;
  const lastRestoredScopeRef = useRef<string | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  useEffect(() => {
    if (!objectId) return;
    return registerUnsavedWork(objectId, () => {
      const liveText = viewRef.current?.state.doc.toString();
      return tabsRef.current.some((tab) => {
        const query = tab.id === activeTabIdRef.current && liveText !== undefined ? liveText : tab.query;
        return tab.isModified || (tab.id === activeTabIdRef.current && liveText !== undefined && query !== tab.query);
      });
    });
  }, [objectId]);

  // Sync query with active tab
  const currentQuery = tabs.find((t) => t.id === activeTabId)?.query ?? "";
  const [hasQueryText, setHasQueryText] = useState(currentQuery.trim().length > 0);
  const tabSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressDocListenerRef = useRef(false);

  const syncEditorToText = useCallback((view: EditorView, text: string, addToHistory = false) => {
    if (view.state.doc.toString() === text) return;
    suppressDocListenerRef.current = true;
    try {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        annotations: Transaction.addToHistory.of(addToHistory),
      });
    } finally {
      suppressDocListenerRef.current = false;
    }
  }, []);

  const syncActiveTabRefFromEditor = useCallback((): QueryTab[] => {
    if (tabSyncTimerRef.current) {
      clearTimeout(tabSyncTimerRef.current);
      tabSyncTimerRef.current = null;
    }
    const view = viewRef.current;
    const tabId = activeTabIdRef.current;
    if (!view || !tabId) return tabsRef.current;
    const liveDoc = view.state.doc.toString();
    if (!tabsRef.current.some((t) => t.id === tabId && t.query !== liveDoc)) {
      return tabsRef.current;
    }
    const nextTabs = tabsRef.current.map((t) =>
      t.id === tabId && t.query !== liveDoc ? { ...t, query: liveDoc, isModified: true } : t
    );
    tabsRef.current = nextTabs;
    return nextTabs;
  }, []);

  const flushActiveTabFromEditor = useCallback(() => {
    const prev = tabsRef.current;
    const next = syncActiveTabRefFromEditor();
    if (next !== prev) {
      setTabs(next);
    }
  }, [syncActiveTabRefFromEditor]);

  useEffect(() => {
    if (!connId || !storageScope || lastRestoredScopeRef.current === storageScope) return;

    // Flush current tabs for previous scope before switching away
    if (lastRestoredScopeRef.current && tabsRef.current.length > 0) {
      const flushed = syncActiveTabRefFromEditor();
      persistTabsToStorage(lastRestoredScopeRef.current, flushed);
      if (activeTabIdRef.current) {
        try {
          localStorage.setItem(
            `easydatabase_console_active_tab_${lastRestoredScopeRef.current}`,
            activeTabIdRef.current
          );
        } catch { /* ignore */ }
      }
    }

    lastRestoredScopeRef.current = storageScope;

    isSwappingConn.current = true;
    const savedTabsStr =
      localStorage.getItem(`easydatabase_console_tabs_${storageScope}`) ??
      localStorage.getItem(`easydatabase_console_tabs_${connId}`);
    const savedActiveTabId =
      localStorage.getItem(`easydatabase_console_active_tab_${storageScope}`) ??
      localStorage.getItem(`easydatabase_console_active_tab_${connId}`);
    if (savedTabsStr) {
      try {
        const parsedTabs = JSON.parse(savedTabsStr);
        tabsRef.current = parsedTabs;
        setTabs(parsedTabs);
        if (savedActiveTabId && parsedTabs.some((t: any) => t.id === savedActiveTabId)) {
          activeTabIdRef.current = savedActiveTabId;
          setActiveTabId(savedActiveTabId);
        } else if (parsedTabs.length > 0) {
          activeTabIdRef.current = parsedTabs[0].id;
          setActiveTabId(parsedTabs[0].id);
        }
      } catch (e) {
        initializeDefaultTabs(connId);
      }
    } else {
      initializeDefaultTabs(connId);
    }
    
    setTimeout(() => {
      isSwappingConn.current = false;
    }, 50);

    setBypassSafety(false);
  }, [connId, storageScope, initializeDefaultTabs, syncActiveTabRefFromEditor]);

  // SQL handed over from the command palette (snippets / history) opens in a new tab.
  const pendingSql = useWorkspaceStore((s) => (objectId ? s.pendingConsoleSql.get(objectId) : undefined));
  const clearPendingConsoleSql = useWorkspaceStore((s) => s.clearPendingConsoleSql);
  const postConsoleRunReceipt = useWorkspaceStore((s) => s.postConsoleRunReceipt);
  const [agentRun, setAgentRun] = useState<{ id: string; sql: string; connId?: string } | null>(null);
  useEffect(() => {
    if (!pendingSql || !objectId || !connId || lastRestoredScopeRef.current !== storageScope) return;
    flushActiveTabFromEditor();
    const newId = `tab-${Date.now()}`;
    const nextTabs = [
      ...tabsRef.current,
      { id: newId, title: pendingSql.title ?? nextQueryTitle(tabsRef.current), query: pendingSql.sql, isModified: true },
    ];
    tabsRef.current = nextTabs;
    activeTabIdRef.current = newId;
    setTabs(nextTabs);
    setActiveTabId(newId);
    if (pendingSql.autoRunOperationId) setAgentRun({ id: pendingSql.autoRunOperationId, sql: pendingSql.sql, connId: pendingSql.connId });
    clearPendingConsoleSql(objectId);
  }, [pendingSql, objectId, connId, storageScope, clearPendingConsoleSql, flushActiveTabFromEditor]);

  // Push tab query into CodeMirror ONLY when switching tabs or scope
  useEffect(() => {
    if (tabSyncTimerRef.current) {
      clearTimeout(tabSyncTimerRef.current);
      tabSyncTimerRef.current = null;
    }
    const targetQuery = tabsRef.current.find((t) => t.id === activeTabId)?.query ?? "";
    setHasQueryText(targetQuery.trim().length > 0);
    const view = viewRef.current;
    if (view) {
      syncEditorToText(view, targetQuery, false);
    }
  }, [activeTabId, storageScope, syncEditorToText]);

  const {
    handleAddTab, handleCloseTabs, handleMoveTab, handleTogglePin,
    handleDuplicateTab, handleSelectTab, handleRenameTab,
  } = useTabHandlers({ tabsRef, activeTabIdRef, setTabs, setActiveTabId, flushActiveTabFromEditor });

  const updateTabQuery = useCallback((newQuery: string) => {
    const tabId = activeTabIdRef.current;
    setHasQueryText(newQuery.trim().length > 0);
    const nextTabs = tabsRef.current.map((t) =>
      t.id === tabId ? { ...t, query: newQuery, isModified: true } : t
    );
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
  }, []);

  useEffect(() => {
    if (!storageScope || tabs.length === 0 || isSwappingConn.current) return;
    const timer = setTimeout(() => {
      persistTabsToStorage(storageScope, tabs);
    }, 600);
    return () => {
      clearTimeout(timer);
    };
  }, [tabs, storageScope]);

  useEffect(() => {
    if (!storageScope || !activeTabId || isSwappingConn.current) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(`easydatabase_console_active_tab_${storageScope}`, activeTabId);
      } catch { /* ignore */ }
    }, 600);
    return () => {
      clearTimeout(timer);
    };
  }, [activeTabId, storageScope]);

  // Flush unsaved editor changes on component unmount
  useEffect(() => {
    return () => {
      const flushed = syncActiveTabRefFromEditor();
      const scope = lastRestoredScopeRef.current;
      if (!isSwappingConn.current && scope && flushed.length > 0) {
        persistTabsToStorage(scope, flushed);
        if (activeTabIdRef.current) {
          try {
            localStorage.setItem(`easydatabase_console_active_tab_${scope}`, activeTabIdRef.current);
          } catch { /* ignore */ }
        }
      }
    };
  }, [syncActiveTabRefFromEditor]);

  // Load schema for auto-completion when connection changes.
  useEffect(() => {
    if (!connId) return;

    const loadSchema = async () => {
      try {
        const schemaData = await (effectiveNamespace
          ? describeSchema(connId, effectiveNamespace)
          : describeSchema(connId));
        const tables: TableInfo[] = schemaData.map((s) => ({ name: s.table_name }));
        const tableColumns = new Map<string, { name: string; type: string }[]>();

        for (const s of schemaData) {
          tableColumns.set(
            s.table_name,
            s.columns.map((c) => ({ name: c.name, type: c.data_type }))
          );
        }

        setSchemaCache({
          tables,
          tableColumns,
          timestamp: Date.now(),
        });
      } catch {
        // Schema loading is best-effort for completions
      }
    };

    loadSchema();
  }, [connId, isMongoConnection, effectiveNamespace]);

  // MongoDB: list databases for the console's db selector.
  useEffect(() => {
    if (!connId || !isMongoConnection) { setMongoDbs([]); setMongoDb(""); return; }
    listDatabases(connId)
      .then((dbs) => {
        setMongoDbs(dbs);
        setMongoDb((cur) => cur || openObj?.database || dbs[0] || "");
      })
      .catch(() => setMongoDbs([]));
  }, [connId, isMongoConnection, openObj?.database]);

  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState("");
  const [errorLocation, setErrorLocation] = useState<ErrorRange | null>(null);
  const [running, setRunning] = useState(false);
  const [cancellableRequest, setCancellableRequest] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const activeRequest = useRef<string | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const startRef = useRef(0);
  const viewRef = useRef<EditorView | null>(null);
  const errorMarkedRef = useRef(false);
  const [sidePanel, setSidePanel] = useState<SidePanelTab | null>(null);
  const [resultsHeight, setResultsHeight] = useState(DEFAULT_RESULTS_HEIGHT);
  const [bottomTab, setBottomTab] = useState<BottomTab>("results");

  const dragRef = useRef<{ startY: number; startH: number } | null>(null);

  const onDragStart = useCallback((e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startH: resultsHeight };
  }, [resultsHeight]);

  const onDragMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const delta = dragRef.current.startY - e.clientY;
    const next = Math.min(MAX_RESULTS_HEIGHT, Math.max(MIN_RESULTS_HEIGHT, dragRef.current.startH + delta));
    setResultsHeight(next);
  }, []);

  const onDragEnd = useCallback(() => { dragRef.current = null; }, []);

  const getEditorQueryText = useCallback((): string => {
    const view = viewRef.current;
    if (view) return view.state.doc.toString();
    return tabsRef.current.find((t) => t.id === activeTabIdRef.current)?.query ?? "";
  }, []);

  const getQueryToRun = useCallback(
    (runAll?: boolean): string => pickQueryToRun(viewRef.current, getEditorQueryText(), runAll),
    [getEditorQueryText],
  );

  /** Underline the failing spot in CodeMirror when the DB error carries line/column/position data. */
  const markErrorInEditor = useCallback((message: string, executedText: string) => {
    const view = viewRef.current;
    if (!view) return;
    const base = view.state.doc.toString().indexOf(executedText);
    const range = base < 0 ? null : parseErrorLocation(message, executedText);
    setErrorLocation(range);
    if (!range) return;
    errorMarkedRef.current = true;
    view.dispatch(setDiagnostics(view.state, [{
      from: base + range.from,
      to: Math.min(base + range.to, view.state.doc.length),
      severity: "error",
      message: message.split("\n")[0],
    }]));
  }, []);

  const clearErrorMark = useCallback(() => {
    setErrorLocation(null);
    const view = viewRef.current;
    if (!view || !errorMarkedRef.current) return;
    errorMarkedRef.current = false;
    view.dispatch(setDiagnostics(view.state, []));
  }, []);

  const execute = useCallback(async (forcedQuery?: string, runAll?: boolean, skipSafetyCheck = false, readOnly = false): Promise<ConsoleRunReceipt | undefined> => {
    if (!connId || running || activeRequest.current) return;
    const textToRun = forcedQuery || getQueryToRun(runAll);
    if (!textToRun.trim()) return;

    // Safety Safeguards DML Check
    const conn = savedConnections.find((c) => c.id === connId);
    const isProd = conn?.advanced?.environment_tag === "production";
    const warnNoWhere = settings.query.danger_warning_no_where;

    if (!skipSafetyCheck && !readOnly && !isRedisConnection && warnNoWhere && !bypassSafety) {
      const actionType = isMongoConnection ? unsafeMongoDml(textToRun) : unsafeSqlDml(textToRun, isMysqlConnection);
      if (actionType) {
        setSafetyCheck({
          isOpen: true,
          isProd,
          actionType,
          pendingQuery: textToRun,
          pendingRunAll: runAll,
        });
        return;
      }
    }

    setRunning(true);
    setResult(null);
    setError("");
    clearErrorMark();
    setElapsed(null);
    startRef.current = Date.now();
    const requestId = crypto.randomUUID();
    activeRequest.current = requestId;
    try {
      const r = await (readOnly
        ? effectiveNamespace
          ? runReadOnlyQuery(connId, textToRun, effectiveNamespace)
          : runReadOnlyQuery(connId, textToRun)
        : runConsoleQuery(connId, textToRun, effectiveNamespace, requestId, () => {
            if (activeRequest.current === requestId) setCancellableRequest(requestId);
          }, (message) => {
            if (activeRequest.current === requestId) {
              setStopping(false);
              toast(message, "error");
            }
          }));
      setResult(r);
      if (r.rows && r.rows.length > 0) {
        setBottomTab("results");
      } else {
        setBottomTab("messages");
      }
      pushHistory(textToRun, connId);
      return { status: "completed", columns: r.columns ?? [], rows: r.rows ?? [], rowCount: r.rows?.length ?? r.rows_affected ?? 0, durationMs: Date.now() - startRef.current };
    } catch (e) {
      const message = String(e);
      setError(message);
      setBottomTab("messages");
      markErrorInEditor(message, textToRun);
      return { status: "error", columns: [], rows: [], rowCount: 0, durationMs: Date.now() - startRef.current, error: message };
    } finally {
      activeRequest.current = null;
      setCancellableRequest(null);
      setStopping(false);
      setElapsed(Date.now() - startRef.current);
      setRunning(false);
    }
  }, [connId, effectiveNamespace, getQueryToRun, running, pushHistory, savedConnections, settings.query.danger_warning_no_where, isMongoConnection, isMysqlConnection, isRedisConnection, bypassSafety, clearErrorMark, markErrorInEditor, toast]);

  const stopQuery = useCallback(async () => {
    if (!cancellableRequest || stopping) return;
    setStopping(true);
    try {
      await cancelConsoleQuery(cancellableRequest);
    } catch (error) {
      toast(String(error), "error");
      setStopping(false);
    }
  }, [cancellableRequest, stopping, toast]);

  // The agent asked this console to run a read: run it here so the user sees the same result.
  useEffect(() => {
    if (!agentRun || running || !connId) return;
    setAgentRun(null);
    const mismatch = consoleConnectionMismatch(agentRun.connId, connId);
    if (mismatch) {
      postConsoleRunReceipt(agentRun.id, mismatch);
      return;
    }
    void execute(agentRun.sql, false, true, true).then((receipt) =>
      postConsoleRunReceipt(agentRun.id, receipt ?? { status: "error", columns: [], rows: [], rowCount: 0, durationMs: 0, error: "The console did not run the query." })
    );
  }, [agentRun, running, connId, execute, postConsoleRunReceipt]);

  const handleConfirmSafety = (dontWarnAgain: boolean) => {
    const query = safetyCheck.pendingQuery;
    const runAll = safetyCheck.pendingRunAll;
    setSafetyCheck(prev => ({ ...prev, isOpen: false }));
    if (dontWarnAgain) {
      setBypassSafety(true);
    }
    execute(query, runAll, true);
  };

  const handleCancelSafety = () => {
    setSafetyCheck(prev => ({ ...prev, isOpen: false }));
  };

  const handleExportResults = useExportResults(result);

  const loadSqlIntoEditor = useCallback((sqlStr: string) => {
    if (tabSyncTimerRef.current) {
      clearTimeout(tabSyncTimerRef.current);
      tabSyncTimerRef.current = null;
    }
    updateTabQuery(sqlStr);
    if (viewRef.current) {
      syncEditorToText(viewRef.current, sqlStr, true);
    }
  }, [updateTabQuery, syncEditorToText]);

  const insertSqlIntoEditor = useCallback((sqlStr: string) => {
    const view = viewRef.current;
    if (!view) {
      updateTabQuery(`${getEditorQueryText()}\n${sqlStr}`.trim());
      return;
    }
    view.dispatch(view.state.replaceSelection(sqlStr));
    view.focus();
  }, [updateTabQuery, getEditorQueryText]);

  const formatQuery = useCallback(() => {
    const rawQuery = getEditorQueryText();
    if (!rawQuery.trim()) return;
    // Only format for SQL databases, skip for MongoDB/Redis
    if (isMongoConnection || isRedisConnection) return;
    if (rawQuery.length > MAX_FORMAT_QUERY_LENGTH) {
      toast(t("largeQueryFormatBlocked"), "info");
      return;
    }
    try {
      const formatted = format(rawQuery, {
        language: isMysqlConnection ? "mysql" : "postgresql",
        keywordCase: "upper",
        indentStyle: "standard",
      });
      loadSqlIntoEditor(formatted);
    } catch {
      // Silently fail for invalid SQL - formatting is best-effort
    }
  }, [getEditorQueryText, isMongoConnection, isRedisConnection, isMysqlConnection, loadSqlIntoEditor, toast, t]);

  const handleMongoDbChange = (db: string) => {
    setMongoDb(db);
  };

  const clearError = useCallback(() => {
    setError("");
    clearErrorMark();
  }, [clearErrorMark]);

  const ai = useConsoleAi({
    connId, namespace: effectiveNamespace, scopeId: objectId || connId, viewRef,
    error,
    isMysql: isMysqlConnection,
    tables: schemaCache.tables,
    getQueryToRun,
    loadSqlIntoEditor,
    clearError,
  });
  const { sqlCompletionSource, mongoCompletionSource } = useSchemaCompletions(schemaCache);

  const executeRef = useRef(execute);
  executeRef.current = execute;

  const editorWordWrap = settings.editor.word_wrap;
  const editorAutoCloseBrackets = settings.editor.auto_close_brackets;
  const cmBasicSetup = useMemo(
    () => ({
      ...CM_BASIC_SETUP,
      closeBrackets: editorAutoCloseBrackets,
    }),
    [editorAutoCloseBrackets]
  );

  // Lightweight update listener: avoids doc.toString() on every keystroke/paste
  const docChangeExtension = useMemo(
    () =>
      EditorView.updateListener.of((vu) => {
        if (!vu.docChanged || suppressDocListenerRef.current) return;
        const doc = vu.state.doc;
        // Fast non-empty check: inspect at most the first 256 characters unless all whitespace
        const sample = doc.sliceString(0, Math.min(doc.length, 256));
        const nonEmpty = sample.trim().length > 0 || (doc.length > 256 && doc.toString().trim().length > 0);
        setHasQueryText((prev) => (prev === nonEmpty ? prev : nonEmpty));

        const tabId = activeTabIdRef.current;
        const currentTab = tabsRef.current.find((t) => t.id === tabId);
        const tabHasText = currentTab ? currentTab.query.trim().length > 0 : false;
        if (currentTab && (!currentTab.isModified || tabHasText !== nonEmpty)) {
          const previewQuery = nonEmpty ? (tabHasText ? currentTab.query : (sample.trim() ? sample : "SQL")) : "";
          const nextTabs = tabsRef.current.map((t) =>
            t.id === tabId ? { ...t, isModified: true, query: previewQuery } : t
          );
          tabsRef.current = nextTabs;
          setTabs(nextTabs);
        }

        if (tabSyncTimerRef.current) {
          clearTimeout(tabSyncTimerRef.current);
        }
        // Longer debounce for large scripts so pasting/scrolling stays 60fps
        const delay = doc.length > MAX_LINT_DOC_LENGTH ? 1200 : 350;
        tabSyncTimerRef.current = setTimeout(() => {
          tabSyncTimerRef.current = null;
          const liveView = viewRef.current;
          const liveTabId = activeTabIdRef.current;
          if (!liveView || !liveTabId) return;
          const liveText = liveView.state.doc.toString();
          if (!tabsRef.current.some((t) => t.id === liveTabId && t.query !== liveText)) {
            return;
          }
          const nextTabs = tabsRef.current.map((t) =>
            t.id === liveTabId && t.query !== liveText
              ? { ...t, query: liveText, isModified: true }
              : t
          );
          tabsRef.current = nextTabs;
          setTabs(nextTabs);
        }, delay);
      }),
    []
  );

  // Choose language extension based on connection type
  const cmExtensions = useMemo(() => [
    docChangeExtension,
    bracketMatching({ maxScanDistance: 2000 }),
    ...(editorWordWrap ? [EditorView.lineWrapping] : []),
    isMongoConnection 
      ? mqlLanguage 
      : sql({ 
          dialect: PostgreSQL, 
          tables: schemaCache.tables.map(t => ({ 
            label: t.name, 
            columns: schemaCache.tableColumns.get(t.name)?.map(c => ({ label: c.name, type: c.type })) || [] 
          })) 
        }),
    ...(isMongoConnection 
      ? [autocompletion({ override: [mongoCompletionSource] })] 
      : [
          autocompletion(),
          PostgreSQL.language.data.of({ autocomplete: sqlCompletionSource }),
          linter(sqlLinter, { delay: 800 })
        ]),
    keymap.of([
      { key: "Mod-Enter", run: () => { executeRef.current(undefined, false); return true; } },
      { key: "Mod-Shift-Enter", run: () => { executeRef.current(undefined, true); return true; } },
    ]),
  ], [docChangeExtension, editorWordWrap, isMongoConnection, schemaCache, mongoCompletionSource, sqlCompletionSource]);

  const noConn = activeConnections.length === 0;
  const env = savedConnections.find((c) => c.id === connId)?.advanced?.environment_tag as Env | undefined;
  const runSnippet = (sqlStr: string) => {
    loadSqlIntoEditor(sqlStr);
    execute(sqlStr);
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <ConsoleToolbar
        connections={activeConnections}
        connId={connId}
        onConnChange={setConnId}
        env={env}
        isMongo={isMongoConnection}
        mongoDbs={mongoDbs}
        mongoDb={mongoDb}
        onMongoDbChange={handleMongoDbChange}
        noConn={noConn}
        running={running}
        canStop={cancellableRequest !== null}
        stopping={stopping}
        onStop={stopQuery}
        hasQueryText={hasQueryText}
        supportsSqlTools={!isMongoConnection && !isRedisConnection}
        analyzingPlan={ai.analyzingPlan}
        explaining={ai.explaining}
        aiOpen={ai.aiOpen}
        sidePanel={sidePanel}
        onRun={() => execute(undefined, false)}
        onRunAll={() => execute(undefined, true)}
        onFormat={formatQuery}
        onAnalyzePlan={ai.handleAnalyzePlan}
        onExplainAi={() => ai.handleExplain(getQueryToRun())}
        onToggleAi={() => { ai.setAiOpen((v) => !v); ai.setAiError(""); }}
        onAskAgent={ai.askAgent}
        onToggleSidePanel={(tab) => setSidePanel((cur) => (cur === tab ? null : tab))}
      />

      {ai.aiOpen && (
        <AiPromptBar
          value={ai.aiPrompt}
          loading={ai.aiLoading}
          error={ai.aiError}
          onChange={ai.setAiPrompt}
          onSubmit={ai.generateQuery}
        />
      )}

      <QueryTabsBar
        tabs={tabs}
        activeTabId={activeTabId}
        onSelectTab={handleSelectTab}
        onAddTab={handleAddTab}
        onCloseTabs={handleCloseTabs}
        onRenameTab={handleRenameTab}
        onMoveTab={handleMoveTab}
        onTogglePin={handleTogglePin}
        onDuplicateTab={handleDuplicateTab}
      />

      {/* Editor over results (vertical split); the snippets/history Drawer overlays the right edge. */}
      <div className="ed-drawer-host flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0 overflow-hidden" style={{ fontSize: `${editorFontSize}px`, fontFamily: editorFontFamily || undefined }}>
          <CodeMirror
            onCreateEditor={(view) => {
              viewRef.current = view;
              const initial = tabsRef.current.find((t) => t.id === activeTabIdRef.current)?.query ?? "";
              if (initial) {
                syncEditorToText(view, initial, false);
              }
            }}
            theme={isDark ? oneDark : "light"}
            extensions={cmExtensions}
            height="100%"
            className="h-full w-full"
            basicSetup={cmBasicSetup}
          />
        </div>

        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("sqlResizeHandle")}
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          className="h-1.5 shrink-0 cursor-row-resize bg-[var(--separator)] hover:bg-[var(--accent)] transition-colors"
        />

        <div style={{ height: resultsHeight }} className="flex flex-col shrink-0 overflow-hidden">
          <ConsoleResults
            result={result}
            error={error}
            errorLocation={errorLocation}
            elapsed={elapsed}
            running={running}
            tab={bottomTab}
            onTabChange={setBottomTab}
            onExport={handleExportResults}
            onAiFix={ai.handleAiQuickFix}
            aiFixing={ai.aiFixing}
            canFix={Boolean(connId)}
            insights={
              <ConsoleInsights
                explainPlan={ai.explainPlan}
                analyzingPlan={ai.analyzingPlan}
                onClosePlan={() => ai.setExplainPlan(null)}
                explanation={ai.explanation}
                explainError={ai.explainError}
                explaining={ai.explaining}
                onCloseExplanation={() => { ai.setExplanation(null); ai.setExplainError(null); }}
              />
            }
          />
        </div>

        {sidePanel && (
          <ConsoleSidePanel
            tab={sidePanel}
            onTabChange={setSidePanel}
            onClose={() => setSidePanel(null)}
            currentSql={currentQuery}
            getCurrentSql={getEditorQueryText}
            onReplace={loadSqlIntoEditor}
            onInsert={insertSqlIntoEditor}
            onRun={runSnippet}
          />
        )}
        <DmlSafetyDialog
          isOpen={safetyCheck.isOpen}
          isProd={safetyCheck.isProd}
          actionType={safetyCheck.actionType}
          onConfirm={handleConfirmSafety}
          onCancel={handleCancelSafety}
        />
      </div>
    </div>
  );
}
