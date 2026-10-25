import { memo, useMemo } from "react";
import { MenuButton, ListRow } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { buildTableMenu } from "./explorerMenus";
import type { ExplorerActions } from "./explorerTypes";

interface ExplorerTableRowProps {
  objId: string;
  connId: string;
  tableName: string;
  engine: string;
  db?: string;
  depth: number;
  isSelected: boolean;
  actions: ExplorerActions;
}

export const ExplorerTableRow = memo(function ExplorerTableRow({
  objId, connId, tableName, engine, db, depth, isSelected, actions,
}: ExplorerTableRowProps) {
  const { t } = useTranslation();
  const menu = useMemo(
    () => buildTableMenu({ objId, connId, engine, tableName, db }, actions, t),
    [objId, connId, engine, tableName, db, actions, t],
  );
  return (
    <ListRow
      role="treeitem"
      depth={depth}
      density="compact"
      leading="table"
      label={tableName}
      selected={isSelected}
      contextMenu={menu}
      actions={<MenuButton items={menu} icon="more-h" label={t("dsActions")} />}
      onClick={() => actions.openTable(connId, engine, tableName, db)}
    />
  );
});
