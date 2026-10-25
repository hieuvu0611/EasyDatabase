import { useCallback, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { describeSql, shareWithAgent } from "../agent/shareWithAgent";

interface Params {
  /** Workspace object id of the console tab (falls back to the connection id). */
  scopeId: string;
  connId: string;
  viewRef: RefObject<EditorView | null>;
  getQueryToRun: () => string;
  error: string;
}

/** "Ask the agent": shares the selected SQL (or the current statement) and the last error, if any. */
export function useAskAgentAboutSql({ scopeId, connId, viewRef, getQueryToRun, error }: Params) {
  const { toast } = useToast();
  const { t } = useTranslation();

  return useCallback(() => {
    const sql = getQueryToRun();
    const sel = viewRef.current?.state.selection.main;
    const hasSelection = Boolean(sel && !sel.empty);
    const shared = [
      shareWithAgent({
        kind: "sql-selection",
        objectId: scopeId,
        connId,
        title: t(hasSelection ? "sqlAgentSelectedSql" : "sqlAgentCurrentStatement"),
        summary: describeSql(sql),
      }),
      ...(error.trim()
        ? [
            shareWithAgent({
              kind: "sql-error",
              objectId: scopeId,
              connId,
              title: t("sqlAgentLastError"),
              summary: error.trim().slice(0, 2000),
            }),
          ]
        : []),
    ];
    const blocked = shared.find((r) => !r.ok);
    if (blocked && !blocked.ok) {
      toast(t("sqlAiBlockedByPolicy").replace("{table}", blocked.blockedTable), "error");
    }
  }, [scopeId, connId, viewRef, getQueryToRun, error, t, toast]);
}
