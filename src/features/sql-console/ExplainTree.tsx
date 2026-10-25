import { useState } from "react";
import { IconButton } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

export interface ExplainNode {
  "Node Type": string;
  "Startup Cost"?: number;
  "Total Cost"?: number;
  "Plan Rows"?: number;
  "Actual Rows"?: number;
  "Actual Total Time"?: number;
  "Relation Name"?: string;
  "Index Name"?: string;
  Plans?: ExplainNode[];
  [k: string]: unknown;
}

const EXPENSIVE_COST = 1000;
const SLOW_MS = 100;
const INDENT_PX = 16;

export function ExplainTree({ node, depth = 0 }: { node: ExplainNode; depth?: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const children = node.Plans ?? [];
  const cost = node["Total Cost"];
  const rows = node["Actual Rows"] ?? node["Plan Rows"];
  const time = node["Actual Total Time"];
  const label = node["Relation Name"] ? `${node["Node Type"]} on ${node["Relation Name"]}` : node["Node Type"];
  const indexNote = node["Index Name"] ? ` using ${node["Index Name"]}` : "";
  const isExpensive = cost !== undefined && cost > EXPENSIVE_COST;

  return (
    <div style={{ paddingLeft: depth * INDENT_PX }}>
      <div className="flex items-center gap-2 py-0.5">
        {children.length > 0 ? (
          <IconButton
            size="sm"
            icon={open ? "chevron-down" : "chevron-right"}
            label={open ? t("sqlCollapse") : t("sqlExpand")}
            tooltip={false}
            onClick={() => setOpen((v) => !v)}
          />
        ) : (
          <span className="w-6 shrink-0" />
        )}
        <span className="ed-t-label" style={{ color: isExpensive ? "var(--warning)" : "var(--text-primary)" }}>
          {label}{indexNote}
        </span>
        <div className="ed-t-mono-caption flex items-center gap-2 ml-auto shrink-0">
          {cost !== undefined && (
            <span style={{ color: isExpensive ? "var(--warning)" : "var(--text-secondary)" }}>cost={cost.toFixed(2)}</span>
          )}
          {rows !== undefined && <span style={{ color: "var(--text-secondary)" }}>rows={rows}</span>}
          {time !== undefined && (
            <span style={{ color: time > SLOW_MS ? "var(--warning)" : "var(--success)" }}>{time.toFixed(2)}ms</span>
          )}
        </div>
      </div>
      {open && children.map((child, i) => <ExplainTree key={i} node={child} depth={depth + 1} />)}
    </div>
  );
}
