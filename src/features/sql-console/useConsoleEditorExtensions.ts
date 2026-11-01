import { useState, useEffect, useMemo, type MutableRefObject } from "react";
import { sql, PostgreSQL, MySQL } from "@codemirror/lang-sql";
import { EditorView, keymap } from "@codemirror/view";
import { bracketMatching } from "@codemirror/language";
import { autocompletion } from "@codemirror/autocomplete";
import { linter } from "@codemirror/lint";
import { listDatabases, describeSchema } from "../explorer/schemaApi";
import type { TableInfo } from "../../shared/types";
import type { QueryTab } from "./QueryTabsBar";
import { useSchemaCompletions, type SchemaCache } from "./useSchemaCompletions";
import {
  CM_BASIC_SETUP,
  MAX_LINT_DOC_LENGTH,
  mqlLanguage,
  sqlLinter,
} from "./editorSupport";

export function useConsoleSchemaAndDbs(
  connId: string,
  isMongoConnection: boolean,
  openObjDatabase?: string,
) {
  const [mongoDbs, setMongoDbs] = useState<string[]>([]);
  const [mongoDb, setMongoDb] = useState(() => openObjDatabase ?? "");
  const effectiveNamespace =
    (isMongoConnection && mongoDb.trim() ? mongoDb.trim() : openObjDatabase?.trim()) ||
    undefined;

  const [schemaCache, setSchemaCache] = useState<SchemaCache>({
    tables: [],
    tableColumns: new Map(),
    timestamp: 0,
  });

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
            s.columns.map((c) => ({ name: c.name, type: c.data_type })),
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

  useEffect(() => {
    if (!connId || !isMongoConnection) {
      setMongoDbs([]);
      setMongoDb("");
      return;
    }
    listDatabases(connId)
      .then((dbs) => {
        setMongoDbs(dbs);
        setMongoDb((cur) => cur || openObjDatabase || dbs[0] || "");
      })
      .catch(() => setMongoDbs([]));
  }, [connId, isMongoConnection, openObjDatabase]);

  return {
    mongoDbs,
    mongoDb,
    setMongoDb,
    effectiveNamespace,
    schemaCache,
  };
}

interface UseConsoleEditorExtensionsParams {
  isMongoConnection: boolean;
  isMysqlConnection?: boolean;
  schemaCache: SchemaCache;
  editorWordWrap: boolean;
  editorAutoCloseBrackets: boolean;
  viewRef: MutableRefObject<EditorView | null>;
  tabsRef: MutableRefObject<QueryTab[]>;
  activeTabIdRef: MutableRefObject<string>;
  tabSyncTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  suppressDocListenerRef: MutableRefObject<boolean>;
  setTabs: (tabs: QueryTab[]) => void;
  setHasQueryText: (value: boolean | ((prev: boolean) => boolean)) => void;
  executeRef: MutableRefObject<(forcedQuery?: string, runAll?: boolean) => unknown>;
}

export function useConsoleEditorExtensions({
  isMongoConnection,
  isMysqlConnection = false,
  schemaCache,
  editorWordWrap,
  editorAutoCloseBrackets,
  viewRef,
  tabsRef,
  activeTabIdRef,
  tabSyncTimerRef,
  suppressDocListenerRef,
  setTabs,
  setHasQueryText,
  executeRef,
}: UseConsoleEditorExtensionsParams) {
  const { sqlCompletionSource, mongoCompletionSource } = useSchemaCompletions(schemaCache);

  const cmBasicSetup = useMemo(
    () => ({
      ...CM_BASIC_SETUP,
      closeBrackets: editorAutoCloseBrackets,
    }),
    [editorAutoCloseBrackets],
  );

  const docChangeExtension = useMemo(
    () =>
      EditorView.updateListener.of((vu) => {
        if (!vu.docChanged || suppressDocListenerRef.current) return;
        const doc = vu.state.doc;
        const sample = doc.sliceString(0, Math.min(doc.length, 256));
        const nonEmpty =
          sample.trim().length > 0 || (doc.length > 256 && doc.toString().trim().length > 0);
        setHasQueryText((prev) => (prev === nonEmpty ? prev : nonEmpty));

        const tabId = activeTabIdRef.current;
        const currentTab = tabsRef.current.find((t) => t.id === tabId);
        const tabHasText = currentTab ? currentTab.query.trim().length > 0 : false;
        if (currentTab && (!currentTab.isModified || tabHasText !== nonEmpty)) {
          const previewQuery = nonEmpty
            ? tabHasText
              ? currentTab.query
              : sample.trim()
              ? sample
              : "SQL"
            : "";
          const nextTabs = tabsRef.current.map((t) =>
            t.id === tabId ? { ...t, isModified: true, query: previewQuery } : t,
          );
          tabsRef.current = nextTabs;
          setTabs(nextTabs);
        }

        if (tabSyncTimerRef.current) {
          clearTimeout(tabSyncTimerRef.current);
        }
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
              : t,
          );
          tabsRef.current = nextTabs;
          setTabs(nextTabs);
        }, delay);
      }),
    [activeTabIdRef, setHasQueryText, setTabs, suppressDocListenerRef, tabSyncTimerRef, tabsRef, viewRef],
  );

  const sqlDialect = isMysqlConnection ? MySQL : PostgreSQL;

  const cmExtensions = useMemo(
    () => [
      docChangeExtension,
      bracketMatching({ maxScanDistance: 2000 }),
      ...(editorWordWrap ? [EditorView.lineWrapping] : []),
      isMongoConnection
        ? mqlLanguage
        : sql({
            dialect: sqlDialect,
            tables: schemaCache.tables.map((t) => ({
              label: t.name,
              columns:
                schemaCache.tableColumns
                  .get(t.name)
                  ?.map((c) => ({ label: c.name, type: c.type })) || [],
            })),
          }),
      ...(isMongoConnection
        ? [autocompletion({ override: [mongoCompletionSource] })]
        : [
            autocompletion(),
            sqlDialect.language.data.of({ autocomplete: sqlCompletionSource }),
            linter(sqlLinter, { delay: 800 }),
          ]),
      keymap.of([
        {
          key: "Mod-Enter",
          run: () => {
            executeRef.current(undefined, false);
            return true;
          },
        },
        {
          key: "Mod-Shift-Enter",
          run: () => {
            executeRef.current(undefined, true);
            return true;
          },
        },
      ]),
    ],
    [
      docChangeExtension,
      editorWordWrap,
      executeRef,
      isMongoConnection,
      mongoCompletionSource,
      schemaCache,
      sqlCompletionSource,
      sqlDialect,
    ],
  );

  return { cmBasicSetup, cmExtensions };
}
