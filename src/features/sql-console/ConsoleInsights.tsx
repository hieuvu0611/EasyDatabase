import { Alert, Icon, IconButton, Spinner } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { ExplainTree, type ExplainNode } from "./ExplainTree";

interface Props {
  explainPlan: ExplainNode | null;
  analyzingPlan: boolean;
  onClosePlan: () => void;
  explanation: string | null;
  explainError: string | null;
  explaining: boolean;
  onCloseExplanation: () => void;
}

/** EXPLAIN ANALYZE tree and AI explanation, stacked above the results header. */
export function ConsoleInsights({
  explainPlan, analyzingPlan, onClosePlan, explanation, explainError, explaining, onCloseExplanation,
}: Props) {
  const { t } = useTranslation();
  return (
    <>
      {(explainPlan || analyzingPlan) && (
        <section className="shrink-0 border-b border-[var(--separator)] max-h-48 overflow-y-auto">
          <div className="flex items-center justify-between px-3 pt-2">
            <div className="flex items-center gap-1.5 ed-t-label" style={{ color: "var(--warning)" }}>
              <Icon name="terminal" size={15} /> {t("queryPlanTitle")}
            </div>
            <IconButton size="sm" icon={<Icon name="x" size={18} />} label={t("sqlClosePlan")} onClick={onClosePlan} />
          </div>
          {analyzingPlan ? (
            <div className="px-3 py-2 flex items-center gap-2 ed-t-caption">
              <Spinner /> {t("runningExplainPlan")}
            </div>
          ) : explainPlan ? (
            <div className="px-3 pb-3 ed-t-mono"><ExplainTree node={explainPlan} /></div>
          ) : null}
        </section>
      )}
      {(explanation || explainError || explaining) && (
        <section className="shrink-0 border-b border-[var(--separator)] max-h-36 overflow-y-auto">
          <div className="flex items-center justify-between px-3 pt-2">
            <div className="flex items-center gap-1.5 ed-t-label" style={{ color: "var(--accent-text)" }}>
              <Icon name="sparkles" size={15} /> {t("aiExplanationPlan")}
            </div>
            <IconButton size="sm" icon={<Icon name="x" size={18} />} label={t("sqlCloseExplanation")} onClick={onCloseExplanation} />
          </div>
          {explaining && (
            <div className="px-3 py-2 flex items-center gap-2 ed-t-caption">
              <Spinner /> {t("explainingAILoading")}
            </div>
          )}
          {explainError && <div className="px-3 pb-2"><Alert tone="destructive" compact details={explainError}>{explainError.split("\n")[0]}</Alert></div>}
          {explanation && <p className="px-3 pb-3 ed-t-body whitespace-pre-wrap">{explanation}</p>}
        </section>
      )}
    </>
  );
}
