import { useCallback } from "react";
import { useDataGridStore } from "./dataGridStore";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { cellByName } from "../../shared/resultSet";
import { describeGridSelection, shareWithAgent } from "../agent/shareWithAgent";
import { currentEgressPolicy } from "../../lib/egressPolicy";
import type { OpenObject } from "../../stores/workspaceStore";
import type { Row } from "../../shared/types";

interface Params {
  object: OpenObject;
  allRows: Row[];
  primaryKey: string | null;
  columnIndex: ReadonlyMap<string, number>;
  filterText: string;
  orderBy: string;
}

/** "Ask the agent about the selected rows": shares row identity (primary keys), filter and sort. */
export function useAskAgentAboutSelection(p: Params) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const selectedRowIndices = useDataGridStore((s) => s.selectedRowIndices);
  const rowsOffset = useDataGridStore((s) => s.rowsOffset);

  const ask = useCallback(() => {
    const withholdKeys = !currentEgressPolicy().allowRowSamples;
    const pkValues = p.primaryKey && !withholdKeys
      ? [...selectedRowIndices]
          .sort((a, b) => a - b)
          // Rows past `rowsOffset` are staged inserts: they have no stored primary key yet.
          .filter((i) => i < rowsOffset)
          .map((i) => p.allRows[i])
          .filter((row): row is Row => Boolean(row))
          .map((row) => String(cellByName(row, p.columnIndex, p.primaryKey as string) ?? ""))
      : [];
    const result = shareWithAgent({
      kind: "grid-selection",
      objectId: p.object.id,
      connId: p.object.connId,
      table: p.object.table,
      title: t("agentShareSelectedRows").replace("{table}", p.object.table),
      summary: describeGridSelection({
        table: p.object.table,
        pkColumn: p.primaryKey,
        pkValues,
        selectedCount: selectedRowIndices.size,
        filter: p.filterText,
        orderBy: p.orderBy,
        withholdKeys,
      }),
    });
    if (!result.ok) {
      toast(t("sqlAiBlockedByPolicy").replace("{table}", result.blockedTable), "error");
    }
  }, [p, selectedRowIndices, rowsOffset, t, toast]);

  return { ask, canAsk: selectedRowIndices.size > 0 };
}
