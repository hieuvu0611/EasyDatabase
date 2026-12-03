import { MessageSquareText } from "lucide-react";
import { Button, IconButton, type MenuEntry } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { OpenObject } from "../../stores/workspaceStore";
import type { ColumnInfo } from "../../shared/types";
import { GridFilterBar } from "./filter/GridFilterBar";
import { ObjectViewToolbar } from "./ObjectViewToolbar";

const AUTO_RELOAD_INTERVALS = [2, 5, 10, 30, 60];

export interface DataGridToolbarProps {
  object: OpenObject;
  columns: ColumnInfo[];
  filterText: string;
  orderBy: string;
  isFilterPaused: boolean;
  filterError: string | null;
  onApplyFilter: (customFilter?: string, customOrder?: string) => void;
  onOrderByChange?: (orderBy: string) => void;
  onTogglePauseFilter: () => void;
  onClearFilter: () => void;
  onRefresh: () => void;
  isBusy: boolean;
  hasChanges: boolean;
  visibleColumnCount: number;
  totalColumnCount: number;
  onManageColumns: () => void;
  autoReload: boolean;
  autoReloadInterval: number;
  onAutoReloadToggle: (v: boolean) => void;
  onAutoReloadIntervalChange: (v: number) => void;
  rowActions: {
    addRow: () => void;
    deleteSelected: () => void;
    copySelectedAsJson: () => void;
    canDelete: boolean;
    deleteDisabledReason?: string;
    canCopy: boolean;
  };
  askAgent: { ask: () => void; canAsk: boolean };
}

/** Table-view toolbar: filter + Add/Delete row inline, only Export/Import/Mock/Columns/Auto reload in ⋮. */
export function DataGridToolbar(props: DataGridToolbarProps) {
  const { t } = useTranslation();
  const { object, rowActions, autoReload, autoReloadInterval } = props;

  const menuItems: MenuEntry[] = [
    {
      label: `${t("manageColumns")} (${props.visibleColumnCount}/${props.totalColumnCount})`,
      icon: "columns",
      onSelect: props.onManageColumns,
    },
    {
      label: autoReload ? `${t("autoReloadToggle")} ✓` : t("autoReloadToggle"),
      icon: "refresh",
      onSelect: () => props.onAutoReloadToggle(!autoReload),
    },
    ...(autoReload
      ? AUTO_RELOAD_INTERVALS.map((sec) => ({
          label: `${sec}${t("seconds")}${sec === autoReloadInterval ? " ✓" : ""}`,
          onSelect: () => props.onAutoReloadIntervalChange(sec),
        }))
      : []),
  ];

  return (
    <ObjectViewToolbar
      object={object}
      onRefresh={props.onRefresh}
      isRefreshing={props.isBusy || (autoReload && !props.hasChanges)}
      menuItems={menuItems}
    >
      <GridFilterBar
        connId={object.connId}
        table={object.table}
        engine={object.engine}
        columns={props.columns}
        appliedFilter={props.filterText}
        orderBy={props.orderBy}
        isPaused={props.isFilterPaused}
        filterError={props.filterError}
        onApplyFilter={props.onApplyFilter}
        onOrderByChange={props.onOrderByChange}
        onTogglePause={props.onTogglePauseFilter}
        onClearFilter={props.onClearFilter}
      />
      <Button icon="plus" aria-label={t("gridAddRow")} onClick={rowActions.addRow}>
        <span className="ed-toolbar-btn-label">{t("gridAddRow")}</span>
      </Button>
      <Button
        icon="trash"
        aria-label={t("gridDeleteRow")}
        onClick={rowActions.deleteSelected}
        disabled={!rowActions.canDelete}
        disabledReason={rowActions.deleteDisabledReason}
      >
        <span className="ed-toolbar-btn-label">{t("gridDeleteRow")}</span>
      </Button>
      <IconButton
        icon="copy"
        label={t("copyRowJson")}
        onClick={rowActions.copySelectedAsJson}
        disabled={!rowActions.canCopy}
      />
      <IconButton
        icon={
          <MessageSquareText
            size={16}
            style={props.askAgent.canAsk ? { color: "var(--icon-purple)" } : undefined}
          />
        }
        label={t("objectAskAgentTip")}
        data-testid="grid-ask-agent-btn"
        onClick={props.askAgent.ask}
        disabled={!props.askAgent.canAsk}
      />
    </ObjectViewToolbar>
  );
}
