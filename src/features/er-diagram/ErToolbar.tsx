import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useErStore } from "./erStore";
import { generateDiff } from "./ddlGenerator";
import {
  normalizeErEdgeStyle,
  normalizeErLayoutMode,
  normalizeErViewMode,
  type ErEdgeStyle,
  type ErLayoutMode,
  type ErViewMode,
} from "./erLayout";
import { ErAddTablePopover } from "./ErAddTablePopover";
import {
  Badge,
  Button,
  CountBadge,
  IconButton,
  MenuButton,
  PopoverButton,
  SearchField,
  SegmentedControl,
  Select,
  Toolbar,
  type MenuEntry,
} from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface ErToolbarProps {
  connId: string;
  dbType: "postgres" | "mysql" | "mongodb" | "redis";
  database?: string;
  isPopoutWindow?: boolean;
  quickJumpOpen: boolean;
  onToggleQuickJump: () => void;
  addTableOpen: boolean;
  onAddTableOpenChange: (open: boolean) => void;
  onOpenSyncModal: () => void;
  onFitView: () => void;
  onToggleFullscreen: () => void;
  onOpenPopout: () => void;
  onJumpToSearchMatch: (direction?: 1 | -1) => void;
  searchMatchCount: number;
  searchMatchIndex: number;
  searchInputRef?: RefObject<HTMLInputElement | null>;
}

const NARROW_TOOLBAR_WIDTH_THRESHOLD = 820;
const COMPACT_TOOLBAR_WIDTH_THRESHOLD = 720;
const VERY_NARROW_TOOLBAR_WIDTH_THRESHOLD = 660;
const DEFAULT_TOOLBAR_WIDTH = 1200;

const LAYOUT_MODES: ErLayoutMode[] = ["hierarchical", "grid", "radial"];
const EDGE_STYLES: ErEdgeStyle[] = ["smoothstep", "bezier", "straight"];
const VIEW_MODES: ErViewMode[] = ["all", "keys", "compact"];

export function ErToolbar({
  connId,
  dbType,
  database,
  isPopoutWindow = false,
  quickJumpOpen,
  onToggleQuickJump,
  addTableOpen,
  onAddTableOpenChange,
  onOpenSyncModal,
  onFitView,
  onToggleFullscreen,
  onOpenPopout,
  onJumpToSearchMatch,
  searchMatchCount,
  searchMatchIndex,
  searchInputRef,
}: ErToolbarProps) {
  const { t } = useTranslation();
  const nodesCount = useErStore((s) => s.nodes.length);
  const saving = useErStore((s) => s.saving);
  const savedRecently = useErStore((s) => s.savedRecently);
  const initialSchema = useErStore((s) => s.initialSchema);
  const currentSchema = useErStore((s) => s.currentSchema);
  const activeDatabase = useErStore((s) => s.database);
  const availableDatabases = useErStore((s) => s.availableDatabases);
  const layoutMode = useErStore((s) => s.layoutMode);
  const viewMode = useErStore((s) => s.viewMode);
  const edgeStyle = useErStore((s) => s.edgeStyle);
  const searchQuery = useErStore((s) => s.searchQuery);
  const aiArranging = useErStore((s) => s.aiArranging);
  const aiPanelOpen = useErStore((s) => s.aiPanelOpen);
  const isFullscreen = useErStore((s) => s.isFullscreen);
  const focusedTableId = useErStore((s) => s.focusedTableId);
  const onlyRelatedTables = useErStore((s) => s.onlyRelatedTables);

  const loadSchema = useErStore((s) => s.loadSchema);
  const switchDatabase = useErStore((s) => s.switchDatabase);
  const saveLayout = useErStore((s) => s.saveLayout);
  const resetLayout = useErStore((s) => s.resetLayout);
  const setLayoutMode = useErStore((s) => s.setLayoutMode);
  const setViewMode = useErStore((s) => s.setViewMode);
  const setEdgeStyle = useErStore((s) => s.setEdgeStyle);
  const setSearchQuery = useErStore((s) => s.setSearchQuery);
  const arrangeWithAi = useErStore((s) => s.arrangeWithAi);
  const addTable = useErStore((s) => s.addTable);
  const setAiPanelOpen = useErStore((s) => s.setAiPanelOpen);
  const setIsToolbarCollapsed = useErStore((s) => s.setIsToolbarCollapsed);
  const setOnlyRelatedTables = useErStore((s) => s.setOnlyRelatedTables);
  const clearRelationFilter = useErStore((s) => s.clearRelationFilter);

  const [toolbarWidth, setToolbarWidth] = useState(DEFAULT_TOOLBAR_WIDTH);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const isNarrow = toolbarWidth < NARROW_TOOLBAR_WIDTH_THRESHOLD;
  const isCompact = toolbarWidth < COMPACT_TOOLBAR_WIDTH_THRESHOLD;
  const isVeryNarrow = toolbarWidth < VERY_NARROW_TOOLBAR_WIDTH_THRESHOLD;

  const normalizedLayoutMode = normalizeErLayoutMode(layoutMode);
  const normalizedViewMode = normalizeErViewMode(viewMode);
  const normalizedEdgeStyle = normalizeErEdgeStyle(edgeStyle);

  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const update = (width: number) => {
      if (width > 0) setToolbarWidth(width);
    };
    update(el.clientWidth);
    const onResize = () => {
      if (toolbarRef.current) update(toolbarRef.current.clientWidth);
    };
    window.addEventListener("resize", onResize);
    if (typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", onResize);
    }
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) update(entry.contentRect.width);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const pendingChangeCount = useMemo(() => {
    if (!initialSchema || !currentSchema || initialSchema === currentSchema) {
      return 0;
    }
    const diff = generateDiff(initialSchema, currentSchema);
    return (
      diff.tablesToCreate.length +
      diff.tablesToDrop.length +
      diff.tablesToAlter.length
    );
  }, [initialSchema, currentSchema]);

  const currentDbValue = activeDatabase || database || "";
  const existingTableNames = Object.keys(currentSchema?.tables ?? {});

  const layoutLabels: Record<ErLayoutMode, string> = {
    hierarchical: t("erLayoutHierarchical"),
    grid: t("erLayoutGrid"),
    radial: t("erLayoutRadial"),
  };
  const edgeLabels: Record<ErEdgeStyle, string> = {
    smoothstep: t("erEdgeSmooth"),
    bezier: t("erEdgeBezier"),
    straight: t("erEdgeStraight"),
  };
  const viewLabels: Record<ErViewMode, string> = {
    all: t("erViewAll"),
    keys: t("erViewKeys"),
    compact: t("erViewCompact"),
  };

  const layoutItems: MenuEntry[] = [
    ...(isCompact
      ? ([
          { heading: t("erViewLabel") },
          ...VIEW_MODES.map((mode) => ({
            label: viewLabels[mode],
            icon: normalizedViewMode === mode ? "check" : undefined,
            onSelect: () => setViewMode(mode),
          })),
          { separator: true },
        ] as MenuEntry[])
      : []),
    { heading: t("erLayoutLabel") },
    ...LAYOUT_MODES.map((mode) => ({
      label: layoutLabels[mode],
      icon: normalizedLayoutMode === mode ? "check" : undefined,
      onSelect: () => setLayoutMode(mode),
    })),
    { separator: true },
    { heading: t("erEdgeLabel") },
    ...EDGE_STYLES.map((style) => ({
      label: edgeLabels[style],
      icon: normalizedEdgeStyle === style ? "check" : undefined,
      onSelect: () => setEdgeStyle(style),
    })),
    { separator: true },
    {
      label: t("erFilterRelatedOnlyBtn"),
      icon: onlyRelatedTables ? "check" : "git-fork",
      onSelect: () => {
        setOnlyRelatedTables(!onlyRelatedTables);
        onFitView();
      },
    },
    {
      label: t("erCleanLayoutBtn"),
      icon: "sparkles",
      onSelect: () => {
        resetLayout();
        onFitView();
      },
    },
    {
      label: t("erAiArrangeBtn"),
      icon: "bot",
      disabled: aiArranging,
      onSelect: () => {
        void arrangeWithAi();
      },
    },
    {
      label: t("erAiPromptBtn"),
      icon: "pencil",
      onSelect: () => setAiPanelOpen(!aiPanelOpen),
    },
  ];

  const moreItems: MenuEntry[] = [
    ...(isNarrow
      ? ([
          {
            label: t("erAddTableBtn"),
            icon: "plus",
            onSelect: () => onAddTableOpenChange(true),
          },
          {
            label: t("erQuickJumpTitle"),
            icon: "table",
            onSelect: onToggleQuickJump,
          },
          { separator: true },
        ] as MenuEntry[])
      : []),
    {
      label: savedRecently
        ? t("erSavedStatus")
        : saving
          ? t("erSavingStatus")
          : t("erSaveLayoutBtn"),
      icon: savedRecently ? "check" : "download",
      disabled: saving,
      onSelect: saveLayout,
    },
    {
      label: t("erReloadSchemaTooltip"),
      icon: "refresh",
      onSelect: () => {
        void loadSchema(connId, dbType, activeDatabase || database);
      },
    },
    { label: t("erFitViewTooltip"), icon: "maximize", onSelect: onFitView },
    ...(isPopoutWindow
      ? []
      : [
          {
            label: t("erPopoutTooltip"),
            icon: "external",
            onSelect: onOpenPopout,
          },
        ]),
    {
      label: isFullscreen ? t("erFullscreenExit") : t("erFullscreenEnter"),
      icon: "maximize",
      onSelect: onToggleFullscreen,
    },
    { separator: true },
    {
      label: t("erCollapseToolbarTooltip"),
      icon: "chevron-left",
      onSelect: () => setIsToolbarCollapsed(true),
    },
  ];

  return (
    <div
      ref={toolbarRef}
      style={{ position: "relative", zIndex: "var(--z-navigation)" }}
    >
      <Toolbar label={t("erDesignerTitle")}>
        {availableDatabases.length > 0 ? (
          <div style={{ minWidth: isVeryNarrow ? 88 : 120, maxWidth: isVeryNarrow ? 120 : 200 }}>
            <Select
              size="sm"
              aria-label={t("erDatabaseSelectLabel")}
              value={currentDbValue}
              options={availableDatabases}
              onChange={(e) => switchDatabase(e.target.value)}
            />
          </div>
        ) : null}

        <Toolbar.Grow style={isVeryNarrow ? { minWidth: 88 } : undefined}>
          <div className="flex items-center" style={{ gap: "var(--space-2)" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <SearchField
                ref={searchInputRef}
                value={searchQuery}
                onValueChange={setSearchQuery}
                placeholder={t("erSearchPlaceholder")}
                aria-label={t("erSearchPlaceholder")}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onJumpToSearchMatch(e.shiftKey ? -1 : 1);
                }}
              />
            </div>
            {searchQuery ? (
              <Badge mono title={t("erNextMatchTooltip")}>
                {searchMatchCount > 0
                  ? `${searchMatchIndex + 1}/${searchMatchCount}`
                  : "0/0"}
              </Badge>
            ) : null}
          </div>
        </Toolbar.Grow>

        {!isCompact ? (
          <SegmentedControl
            size="sm"
            label={t("erViewLabel")}
            value={normalizedViewMode}
            onChange={(v) => setViewMode(v as ErViewMode)}
            options={VIEW_MODES.map((mode) => ({
              value: mode,
              label: viewLabels[mode],
            }))}
          />
        ) : null}

        <MenuButton
          label={t("erLayoutLabel")}
          items={layoutItems}
          trigger={
            <Button
              icon="sort"
              iconEnd="chevron-down"
              aria-label={t("erLayoutLabel")}
              title={t("erLayoutLabel")}
              data-testid="er-layout-menu-btn"
            >
              {!isVeryNarrow ? <span className="ed-toolbar-btn-label">{t("erLayoutLabel")}</span> : null}
            </Button>
          }
        />

        {!isVeryNarrow ? <Toolbar.Spacer /> : null}

        {!isNarrow ? (
          <>
            <ErAddTablePopover
              open={addTableOpen}
              onOpenChange={onAddTableOpenChange}
              existingNames={existingTableNames}
              onCreate={addTable}
              trigger={
                <Button
                  icon="plus"
                  aria-expanded={addTableOpen}
                  onClick={() => onAddTableOpenChange(!addTableOpen)}
                >
                  {t("erAddTableBtn")}
                </Button>
              }
            />
            <IconButton
              icon="git-fork"
              label={t("erFilterRelatedOnlyTooltip")}
              pressed={onlyRelatedTables || Boolean(focusedTableId)}
              onClick={() => {
                if (focusedTableId) {
                  clearRelationFilter();
                } else {
                  setOnlyRelatedTables(!onlyRelatedTables);
                }
              }}
            />
            <Button
              size="md"
              variant={quickJumpOpen ? "secondary" : "borderless"}
              icon="table"
              aria-label={t("erQuickJumpTitle")}
              aria-pressed={quickJumpOpen}
              title={t("erQuickJumpTitle")}
              onClick={onToggleQuickJump}
            >
              {nodesCount > 0 ? <CountBadge count={nodesCount} tone="neutral" max={9999} /> : null}
            </Button>
          </>
        ) : null}

        <Button
          variant="primary"
          icon="database"
          title={
            pendingChangeCount > 0
              ? `${t("erSyncDbBtn")} (${pendingChangeCount})`
              : t("erSyncDbBtn")
          }
          aria-label={
            pendingChangeCount > 0
              ? `${t("erSyncDbBtn")} (${pendingChangeCount})`
              : t("erSyncDbBtn")
          }
          onClick={onOpenSyncModal}
        >
          {!isVeryNarrow ? <span className="ed-toolbar-btn-label">{t("erSyncDbBtn")}</span> : null}
          {pendingChangeCount > 0 ? (isVeryNarrow ? pendingChangeCount : ` (${pendingChangeCount})`) : ""}
        </Button>

        <PopoverButton
          title={t("erCanvasGuideTitle")}
          width={300}
          trigger={<IconButton icon="info" label={t("erCanvasGuideTitle")} />}
        >
          <ul
            className="ed-t-body"
            style={{
              margin: 0,
              paddingLeft: "var(--space-4)",
              color: "var(--text-secondary)",
            }}
          >
            <li>{t("erGuidePoint1")}</li>
            <li>{t("erGuidePoint2")}</li>
            <li>{t("erGuidePoint3")}</li>
            <li>{t("erGuidePoint4")}</li>
          </ul>
        </PopoverButton>

        <MenuButton label={t("erMoreActionsLabel")} items={moreItems} />
      </Toolbar>
      {isNarrow ? (
        <div
          style={{ position: "absolute", right: 16, top: "100%", width: 0, height: 0, overflow: "hidden" }}
          aria-hidden="true"
        >
          <ErAddTablePopover
            open={addTableOpen}
            onOpenChange={onAddTableOpenChange}
            existingNames={existingTableNames}
            onCreate={addTable}
            trigger={<span />}
          />
        </div>
      ) : null}
    </div>
  );
}
