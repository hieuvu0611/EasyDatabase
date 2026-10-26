import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import type { Edge } from "@xyflow/react";
import type { ErDomainRegion } from "./erLayout";
import type { ErRelationFocusDepth } from "./erRelationFocus";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  SegmentedControl,
  Spinner,
} from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

const stop = (e: ReactPointerEvent) => e.stopPropagation();

const floatingStyle = {
  background: "var(--surface-elevated)",
  border: "1px solid var(--separator)",
  borderRadius: "var(--radius-surface-compact)",
  boxShadow: "var(--shadow-popover)",
} as const;

interface CollapsedPillProps {
  isPopoutWindow: boolean;
  isFullscreen: boolean;
  onExpand: () => void;
  onToggleAiPanel: () => void;
  onFitView: () => void;
  onOpenPopout: () => void;
  onToggleFullscreen: () => void;
}

/** Minimal floating controls shown while the toolbar is collapsed. */
export function CollapsedToolbarPill({
  isPopoutWindow,
  isFullscreen,
  onExpand,
  onToggleAiPanel,
  onFitView,
  onOpenPopout,
  onToggleFullscreen,
}: CollapsedPillProps) {
  const { t } = useTranslation();
  return (
    <div
      onPointerDown={stop}
      className="absolute flex items-center"
      style={{
        ...floatingStyle,
        top: "var(--space-3)",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: "var(--z-canvas-overlay)",
        gap: "var(--space-1)",
        padding: "var(--space-1)",
      }}
    >
      <Button size="sm" variant="borderless" icon="chevron-down" onClick={onExpand}>
        {t("erExpandToolbarTooltip")}
      </Button>
      <Button size="sm" variant="borderless" icon="sparkles" onClick={onToggleAiPanel}>
        {t("erAiPromptBtn")}
      </Button>
      <IconButton size="sm" icon="maximize" label={t("erFitViewTooltip")} onClick={onFitView} />
      {!isPopoutWindow ? (
        <IconButton size="sm" icon="external" label={t("erPopoutTooltip")} onClick={onOpenPopout} />
      ) : null}
      {isFullscreen ? (
        <Button size="sm" variant="primary" onClick={onToggleFullscreen}>
          {t("erFullscreenExitBtn")}
        </Button>
      ) : null}
    </div>
  );
}

interface OverviewBannerProps {
  zoomPercent: number;
  domainRegions: ErDomainRegion[];
  tableCount: number;
  onFocusDomainRegion: (region: ErDomainRegion) => void;
  onToggleQuickJump: () => void;
  onFocusSearch: () => void;
  onZoomToReadable: () => void;
}

const MAX_BANNER_DOMAINS = 5;

/** Orientation banner shown when the diagram is zoomed out too far to read. */
export function OverviewBanner({
  zoomPercent,
  domainRegions,
  tableCount,
  onFocusDomainRegion,
  onToggleQuickJump,
  onFocusSearch,
  onZoomToReadable,
}: OverviewBannerProps) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="er-overview-prompt"
      onPointerDown={stop}
      className="absolute flex flex-wrap items-center justify-center"
      style={{
        ...floatingStyle,
        top: "var(--space-3)",
        left: "50%",
        transform: "translateX(-50%)",
        maxWidth: "92%",
        zIndex: "var(--z-canvas-overlay)",
        gap: "var(--space-2)",
        padding: "var(--space-2) var(--space-3)",
      }}
    >
      <Badge tone="accent">
        {t("erOverviewBadge")} ({zoomPercent}%)
      </Badge>
      <span className="ed-t-body">{t("erOverviewPrompt")}</span>
      {domainRegions.slice(0, MAX_BANNER_DOMAINS).map((reg) => (
        <Button
          key={reg.id}
          size="sm"
          variant="borderless"
          title={reg.name}
          aria-label={reg.name}
          icon={
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "var(--radius-pill)",
                background: reg.color,
                display: "inline-block",
              }}
            />
          }
          onClick={() => onFocusDomainRegion(reg)}
        >
          {reg.name} {reg.tableCount}
        </Button>
      ))}
      <Button
        size="sm"
        icon="table"
        title={t("erQuickJumpTitle")}
        aria-label={t("erQuickJumpTitle")}
        onClick={onToggleQuickJump}
      >
        {t("erQuickJumpBtn")} ({tableCount})
      </Button>
      <Button
        size="sm"
        icon="search"
        title={t("erOverviewSearchAction")}
        aria-label={t("erOverviewSearchAction")}
        onClick={onFocusSearch}
      >
        {t("erOverviewSearchAction")}
      </Button>
      <Button
        size="sm"
        variant="primary"
        icon="plus"
        title={t("erOverviewZoom100Action")}
        aria-label={t("erOverviewZoom100Action")}
        onClick={onZoomToReadable}
      >
        {t("erOverviewZoom100Action")}
      </Button>
    </div>
  );
}

interface RelationFocusBannerProps {
  focusedTableId: string | null;
  focusDepth: ErRelationFocusDepth;
  onlyRelatedTables: boolean;
  visibleTableCount: number;
  totalTableCount: number;
  visibleRelationCount: number;
  onChangeDepth: (depth: ErRelationFocusDepth) => void;
  onClearFilter: () => void;
}

/** Floating top-center banner shown when viewing a table's relation subgraph or related-only filter. */
export function RelationFocusBanner({
  focusedTableId,
  focusDepth,
  onlyRelatedTables,
  visibleTableCount,
  totalTableCount,
  visibleRelationCount,
  onChangeDepth,
  onClearFilter,
}: RelationFocusBannerProps) {
  const { t } = useTranslation();
  if (!focusedTableId && !onlyRelatedTables) return null;

  return (
    <div
      data-testid="er-relation-focus-banner"
      onPointerDown={stop}
      className="absolute flex flex-wrap items-center justify-center"
      style={{
        ...floatingStyle,
        top: "var(--space-3)",
        left: "50%",
        transform: "translateX(-50%)",
        maxWidth: "92%",
        zIndex: "var(--z-canvas-overlay)",
        gap: "var(--space-2)",
        padding: "var(--space-2) var(--space-3)",
      }}
    >
      <Badge tone="accent">
        {focusedTableId
          ? `${t("erFocusBannerBadge")}: ${focusedTableId}`
          : t("erFilterRelatedOnlyBtn")}
      </Badge>
      <span className="ed-t-body" style={{ color: "var(--text-secondary)" }}>
        {focusedTableId
          ? visibleRelationCount > 0
            ? t("erFocusBannerTableDesc")
                .replace("{tables}", String(visibleTableCount))
                .replace("{relations}", String(visibleRelationCount))
            : t("erFocusBannerNoRelations")
          : t("erFocusBannerRelatedOnlyDesc")
              .replace("{visible}", String(visibleTableCount))
              .replace("{total}", String(totalTableCount))}
      </span>
      {focusedTableId ? (
        <SegmentedControl
          size="sm"
          label={t("erFocusBannerBadge")}
          value={focusDepth === "all" ? "all" : "1"}
          onChange={(v) => onChangeDepth(v === "all" ? "all" : 1)}
          options={[
            { value: "1", label: t("erFocusDepthDirect") },
            { value: "all", label: t("erFocusDepthAll") },
          ]}
        />
      ) : null}
      <Button
        size="sm"
        icon="x"
        title={t("erShowAllTablesBtn")}
        aria-label={t("erShowAllTablesBtn")}
        onClick={onClearFilter}
      >
        {t("erShowAllTablesBtn")}
      </Button>
    </div>
  );
}

interface ZoomDockProps {
  isFullscreen: boolean;
  isPopoutWindow: boolean;
  hasExpandedTables: boolean;
  onZoomStep: (factor: number) => void;
  onFitView: () => void;
  onToggleExpandAll: () => void;
  onOpenPopout: () => void;
  onToggleFullscreen: () => void;
}

const ZOOM_OUT_FACTOR = 0.8;
const ZOOM_IN_FACTOR = 1.25;

/** Bottom-left zoom / fit / expand / popout / fullscreen controls. */
export function ZoomDock({
  isFullscreen,
  isPopoutWindow,
  hasExpandedTables,
  onZoomStep,
  onFitView,
  onToggleExpandAll,
  onOpenPopout,
  onToggleFullscreen,
}: ZoomDockProps) {
  const { t } = useTranslation();
  return (
    <div
      onPointerDown={stop}
      role="group"
      aria-label={t("erFitViewTooltip")}
      className="absolute flex items-center"
      style={{
        ...floatingStyle,
        bottom: "var(--space-4)",
        left: "var(--space-4)",
        zIndex: "var(--z-canvas-overlay)",
        padding: "var(--space-1)",
        gap: "var(--space-1)",
      }}
    >
      <IconButton icon="minus" label={t("erZoomOutTooltip")} onClick={() => onZoomStep(ZOOM_OUT_FACTOR)} />
      <IconButton icon="plus" label={t("erZoomInTooltip")} onClick={() => onZoomStep(ZOOM_IN_FACTOR)} />
      <IconButton icon="maximize" label={t("erFitViewTooltip")} onClick={onFitView} />
      <IconButton
        icon={hasExpandedTables ? "chevrons-left" : "chevrons-ud"}
        label={hasExpandedTables ? t("erCollapseAllTooltip") : t("erExpandAllTooltip")}
        onClick={onToggleExpandAll}
      />
      {!isPopoutWindow ? (
        <IconButton icon="external" label={t("erPopoutTooltip")} onClick={onOpenPopout} />
      ) : null}
      <IconButton
        icon="monitor"
        pressed={isFullscreen}
        label={isFullscreen ? t("erFullscreenExit") : t("erFullscreenEnter")}
        onClick={onToggleFullscreen}
      />
    </div>
  );
}

interface MiniMapPanelProps {
  isVisible: boolean;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  onPointerDownCanvas: (e: ReactPointerEvent<HTMLCanvasElement>) => void;
  onSetVisible: (visible: boolean) => void;
}

const MINIMAP_WIDTH = 168;
const MINIMAP_HEIGHT = 108;

/** Bottom-right minimap with show / hide toggle. */
export function MiniMapPanel({
  isVisible,
  canvasRef,
  onPointerDownCanvas,
  onSetVisible,
}: MiniMapPanelProps) {
  const { t } = useTranslation();
  return (
    <div
      onPointerDown={stop}
      className="absolute flex flex-col items-end"
      style={{
        bottom: "var(--space-4)",
        right: "var(--space-4)",
        zIndex: "var(--z-canvas-overlay)",
        gap: "var(--space-1)",
      }}
    >
      {isVisible ? (
        <div style={{ ...floatingStyle, padding: "var(--space-1)", position: "relative" }}>
          <canvas
            aria-hidden="true"
            ref={canvasRef}
            width={MINIMAP_WIDTH}
            height={MINIMAP_HEIGHT}
            onPointerDown={onPointerDownCanvas}
            style={{ display: "block", cursor: "crosshair" }}
          />
          <div style={{ position: "absolute", top: 4, right: 4 }}>
            <IconButton
              size="sm"
              icon="x"
              label={t("erToggleMiniMapTooltip")}
              onClick={() => onSetVisible(false)}
            />
          </div>
        </div>
      ) : (
        <IconButton
          icon="git-fork"
          label={t("erToggleMiniMapTooltip")}
          onClick={() => onSetVisible(true)}
        />
      )}
    </div>
  );
}

interface EmptyOverlayProps {
  onAddTable: () => void;
}

export function EmptySchemaOverlay({ onAddTable }: EmptyOverlayProps) {
  const { t } = useTranslation();
  return (
    <div
      onPointerDown={stop}
      className="absolute inset-0 flex items-center justify-center"
      style={{ background: "var(--canvas)", zIndex: "var(--z-canvas-overlay)" }}
    >
      <EmptyState
        icon="database"
        title={t("erEmptySchemaTitle")}
        description={t("erEmptySchemaDesc")}
        actions={
          <Button variant="primary" icon="plus" onClick={onAddTable}>
            {t("erAddTableBtn")}
          </Button>
        }
      />
    </div>
  );
}

export function LoadingOverlay() {
  const { t } = useTranslation();
  return (
    <div
      onPointerDown={stop}
      className="absolute inset-0 flex flex-col items-center justify-center"
      style={{
        background: "var(--canvas)",
        opacity: 0.9,
        gap: "var(--space-2)",
        zIndex: "var(--z-canvas-overlay)",
      }}
    >
      <Spinner size={24} />
      <span className="ed-t-body" style={{ color: "var(--text-secondary)" }}>
        {t("erReadingMeta")}
      </span>
    </div>
  );
}

interface AiNoticeProps {
  message: string;
  onOpen: () => void;
  onDismiss: () => void;
}

export function AiNoticeBar({ message, onOpen, onDismiss }: AiNoticeProps) {
  const { t } = useTranslation();
  return (
    <div
      className="absolute flex items-center"
      style={{
        ...floatingStyle,
        top: "var(--space-3)",
        right: "var(--space-3)",
        zIndex: "var(--z-canvas-overlay)",
        gap: "var(--space-1)",
        padding: "var(--space-1) var(--space-2)",
      }}
    >
      <Button size="sm" variant="borderless" icon="sparkles" onClick={onOpen}>
        {message}
      </Button>
      <IconButton
        size="sm"
        icon="x"
        label={t("erDismissAiNoticeLabel")}
        onClick={onDismiss}
      />
    </div>
  );
}

interface SelectedEdgeBarProps {
  edge: Edge;
  onDelete: () => void;
  onClose: () => void;
}

export function SelectedEdgeBar({ edge, onDelete, onClose }: SelectedEdgeBarProps) {
  const { t } = useTranslation();
  const label =
    (edge.data?.label as string) || `${edge.source} → ${edge.target}`;
  return (
    <div
      className="absolute flex items-center"
      style={{
        ...floatingStyle,
        bottom: "var(--space-4)",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: "var(--z-canvas-overlay)",
        gap: "var(--space-3)",
        padding: "var(--space-2) var(--space-3)",
      }}
    >
      <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>{label}</span>
      {edge.data?.isInferred ? (
        <Badge tone="accent">{t("erInferredBadge")}</Badge>
      ) : null}
      <Button size="sm" variant="destructive" icon="trash" onClick={onDelete}>
        {t("erDeleteRelationBtn")}
      </Button>
      <IconButton
        size="sm"
        icon="x"
        label={t("erCloseEdgePopoverLabel")}
        onClick={onClose}
      />
    </div>
  );
}

interface StatusLineProps {
  tableCount: number;
  relationCount: number;
  domainCount: number;
  inferredCount: number;
  zoomLabelRef: RefObject<HTMLSpanElement | null>;
  initialZoomPercent: number;
  onFitView: () => void;
  onToggleAiPanel: () => void;
}

/** Canvas status line: counts, domains, inferred relations and live zoom. */
export function CanvasStatusLine({
  tableCount,
  relationCount,
  domainCount,
  inferredCount,
  zoomLabelRef,
  initialZoomPercent,
  onFitView,
  onToggleAiPanel,
}: StatusLineProps) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="flex items-center shrink-0 ed-t-caption"
      style={{
        gap: "var(--space-3)",
        padding: "var(--space-1) var(--space-3)",
        borderTop: "1px solid var(--separator)",
        background: "var(--surface)",
        color: "var(--text-secondary)",
      }}
    >
      <span>
        {t("erStatusLine")
          .replace("{tables}", String(tableCount))
          .replace("{relations}", String(relationCount))}
      </span>
      {domainCount > 0 ? (
        <Button size="sm" variant="borderless" icon="sparkles" onClick={onToggleAiPanel}>
          {domainCount} {t("erDomainsStat")}
        </Button>
      ) : null}
      {inferredCount > 0 ? (
        <Badge tone="accent">
          {inferredCount} {t("erInferredBadge")}
        </Badge>
      ) : null}
      <span style={{ flex: 1 }} />
      <Button
        size="sm"
        variant="borderless"
        title={t("erFitViewTooltip")}
        aria-label={t("erFitViewTooltip")}
        onClick={onFitView}
      >
        <span ref={zoomLabelRef} style={{ fontFamily: "var(--font-mono)" }}>
          {initialZoomPercent}%
        </span>
      </Button>
    </div>
  );
}

