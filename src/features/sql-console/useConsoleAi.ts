import { useCallback, useEffect, useState, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import { useAskAgentAboutSql } from "./useAskAgentAboutSql";
import { runQuery } from "../object-view/objectApi";
import { cellAt } from "../../shared/resultSet";
import { listTables } from "../explorer/schemaApi";
import { buildSchemaContext, buildTableListContext } from "../../lib/schemaContext";
import { currentEgressPolicy, findBlockedReference } from "../../lib/egressPolicy";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import type { TableInfo } from "../../shared/types";
import { explainSql, fixSqlError, generateSql } from "./aiApi";
import type { ExplainNode } from "./ExplainTree";

interface Params {
  connId: string;
  namespace?: string;
  /** Workspace object id of the console tab (falls back to the connection id). */
  scopeId: string;
  viewRef: RefObject<EditorView | null>;
  error: string;
  isMysql: boolean;
  tables: TableInfo[];
  getQueryToRun: () => string;
  loadSqlIntoEditor: (sql: string) => void;
  clearError: () => void;
}

/** Throws a user-facing error when text the app attaches automatically (editor SQL, DB errors) mentions a blocked table. Text the user types into a prompt is their own choice and is not checked. */
function assertSendable(text: string, message: (table: string) => string): void {
  const table = findBlockedReference(currentEgressPolicy(), text);
  if (table) throw new Error(message(table));
}

/** AI generate / explain / quick-fix and EXPLAIN ANALYZE state for the console. */
export function useConsoleAi({ connId, namespace, scopeId, viewRef, error, isMysql, tables, getQueryToRun, loadSqlIntoEditor, clearError }: Params) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const blockedMessage = useCallback(
    (table: string) => t("sqlAiBlockedByPolicy").replace("{table}", table),
    [t]
  );
  const askAgent = useAskAgentAboutSql({ scopeId, connId, viewRef, getQueryToRun, error });
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiFixing, setAiFixing] = useState(false);
  const [aiError, setAiError] = useState("");
  const [explanation, setExplanation] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [explainPlan, setExplainPlan] = useState<ExplainNode | null>(null);
  const [analyzingPlan, setAnalyzingPlan] = useState(false);

  // Reset explain states on connection change
  useEffect(() => {
    setExplainPlan(null);
    setExplanation(null);
    setExplainError(null);
  }, [connId]);

  const handleExplain = useCallback(async (queryToExplain: string) => {
    if (!queryToExplain.trim() || !connId) return;
    setExplaining(true);
    setExplainError(null);
    setExplanation(null);
    try {
      assertSendable(queryToExplain, blockedMessage);
      const schemaContext = await buildSchemaContext(connId, tables.map((x) => x.name), namespace);
      setExplanation(await explainSql(queryToExplain, schemaContext));
    } catch (e) {
      setExplainError(String(e));
    } finally {
      setExplaining(false);
    }
  }, [connId, namespace, tables, blockedMessage]);

  const handleAnalyzePlan = useCallback(async () => {
    const q = getQueryToRun();
    if (!q.trim() || !connId) return;
    setAnalyzingPlan(true);
    setExplainPlan(null);
    setExplainError(null);
    try {
      const explainQueryStr = isMysql ? `EXPLAIN FORMAT=JSON ${q}` : `EXPLAIN (ANALYZE, FORMAT JSON) ${q}`;
      const res = await runQuery(connId, explainQueryStr, namespace);
      const raw = cellAt(res.rows[0], 0);
      if (typeof raw === "string") {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed[0]?.Plan) {
          setExplainPlan(parsed[0].Plan);
        } else if (parsed?.query_block) {
          const qb = parsed.query_block;
          setExplainPlan({
            "Node Type": qb.table?.access_type ? `MySQL ${qb.table.access_type}` : "MySQL Query Block",
            "Relation Name": qb.table?.table_name,
            "Total Cost": qb.cost_info?.query_cost ? Number(qb.cost_info.query_cost) : undefined,
            "Plan Rows": qb.table?.rows_examined_per_scan,
          });
        } else {
          setExplanation(JSON.stringify(parsed, null, 2));
        }
      } else if (raw && typeof raw === "object") {
        const obj = raw as { Plan?: ExplainNode }[];
        if (Array.isArray(obj) && obj[0]?.Plan) {
          setExplainPlan(obj[0].Plan);
        } else {
          setExplanation(JSON.stringify(obj, null, 2));
        }
      }
    } catch (e) {
      setExplainError(String(e));
    } finally {
      setAnalyzingPlan(false);
    }
  }, [connId, namespace, getQueryToRun, isMysql]);

  const generateQuery = useCallback(async () => {
    if (!aiPrompt.trim() || aiLoading) return;
    setAiLoading(true);
    setAiError("");
    try {
      let schemaContext = "";
      if (connId) {
        try {
          const list = await (namespace ? listTables(connId, namespace) : listTables(connId));
          schemaContext = buildTableListContext(list.map((x) => x.name));
        } catch { /* schema context is best-effort */ }
      }
      loadSqlIntoEditor(await generateSql(aiPrompt, schemaContext));
      setAiOpen(false);
      setAiPrompt("");
    } catch (e) {
      setAiError(String(e));
    } finally {
      setAiLoading(false);
    }
  }, [aiPrompt, aiLoading, connId, namespace, loadSqlIntoEditor]);

  const handleAiQuickFix = useCallback(async () => {
    if (!error || !connId || aiFixing) return;
    const q = getQueryToRun();
    if (!q.trim()) return;

    setAiFixing(true);
    try {
      assertSendable(`${q}\n${error}`, blockedMessage);
      const fixed = await fixSqlError(q, error, buildTableListContext(tables.map((x) => x.name)));
      loadSqlIntoEditor(fixed);
      toast(t("sqlAiFixed"), "success");
      clearError();
    } catch (e) {
      toast(t("sqlAiFixFailed").replace("{error}", String(e)), "error");
    } finally {
      setAiFixing(false);
    }
  }, [error, connId, aiFixing, getQueryToRun, tables, loadSqlIntoEditor, toast, t, clearError, blockedMessage]);

  return {
    aiOpen, setAiOpen, aiPrompt, setAiPrompt, aiLoading, aiFixing, aiError, setAiError,
    explanation, setExplanation, explaining, explainError, setExplainError,
    explainPlan, setExplainPlan, analyzingPlan,
    handleExplain, handleAnalyzePlan, generateQuery, handleAiQuickFix, askAgent,
  };
}
