import { useEffect, useRef, useState } from "react";
import { MessageSquareText } from "lucide-react";
import { Button, IconButton, type MenuEntry } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { OpenObject } from "../../stores/workspaceStore";
import type { ColumnInfo } from "../../shared/types";
import { GridFilterBar } from "./filter/GridFilterBar";
import { ObjectViewToolbar } from "./ObjectViewToolbar";

const AUTO_RELOAD_INTERVALS = [2, 5, 10, 30, 60];
const TIGHT_TOOLBAR_WIDTH_THRESHOLD = 520;
const DEFAULT_TOOLBAR_WIDTH = 1200;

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
  const probeRef = useRef<HTMLSpanElement>(null);
  const [toolbarWidth, setToolbarWidth] = useState(DEFAULT_TOOLBAR_WIDTH);

  useEffect(() => {
    const host = probeRef.current?.closest(".ed-subtoolbar");
    if (!host) return;
    const update = (w: number) => {
      if (w > 0) setToolbarWidth(w);
    };
    update(host.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) update(entry.contentRect.width);
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, []);

  const isTight = toolbarWidth < TIGHT_TOOLBAR_WIDTH_THRESHOLD;

  const tightActionItems: MenuEntry[] = isTight
    ? [
        {
          label: t("gridDeleteRow"),
          icon: "trash",
          disabled: !rowActions.canDelete,
          onSelect: rowActions.deleteSelected,
        },
        {
          label: t("copyRowJson"),
          icon: "copy",
          disabled: !rowActions.canCopy,
          onSelect: rowActions.copySelectedAsJson,
        },
        {
          label: t("objectAskAgentTip"),
          icon: <MessageSquareText size={16} style={props.askAgent.canAsk ? { color: "var(--icon-purple)" } : undefined} />,
          disabled: !props.askAgent.canAsk,
          onSelect: props.askAgent.ask,
        },
        { separator: true },
      ]
    : [];

  const menuItems: MenuEntry[] = [
    ...tightActionItems,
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
      <span ref={probeRef} className="hidden" aria-hidden="true" />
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
      {!isTight ? (
        <>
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
        </>
      ) : null}
    </ObjectViewToolbar>
  );
}
