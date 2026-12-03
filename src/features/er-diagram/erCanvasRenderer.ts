import type { Node } from "@xyflow/react";
import { NODE_MIN_WIDTH, type ErDomainRegion, type ErEdgeStyle } from "./erLayout";
import { readErCanvasColors } from "./erCanvasColors";
import { drawRoundedRectPath, type ComputedEdgeGeometry } from "./erCanvasGeometry";
import type { BatchedEdgePaths, NodeMeta } from "./erSceneTopology";

export interface ViewportTransform {
  x: number;
  y: number;
  zoom: number;
}

export interface ConnectDraft {
  sourceTable: string;
  sourceCol: string;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
}

export function drawErCanvasAndMinimap({
  canvas,
  container,
  mini,
  vp,
  activeHoveredId,
  livePosOverrides,
  connectDraft,
  nodes,
  nodesCount,
  domainRegions,
  nodeMetaMap,
  selectedEdgeId,
  edgeStyle,
  staticEdgeGeometries,
  batchedEdgePaths,
  staticWorldBounds,
  computeEdgeGeometries,
  isMiniMapVisible,
  zoomLabelEl,
  syncZoomState,
}: {
  canvas: HTMLCanvasElement;
  container: HTMLDivElement;
  mini: HTMLCanvasElement | null;
  vp: ViewportTransform;
  activeHoveredId: string | null;
  livePosOverrides: Map<string, { x: number; y: number }>;
  connectDraft: ConnectDraft | null;
  nodes: Node[];
  nodesCount: number;
  domainRegions: ErDomainRegion[];
  nodeMetaMap: Map<string, NodeMeta>;
  selectedEdgeId: string | null;
  edgeStyle: ErEdgeStyle;
  staticEdgeGeometries: ComputedEdgeGeometry[];
  batchedEdgePaths: BatchedEdgePaths | null;
  staticWorldBounds: { minX: number; minY: number; maxX: number; maxY: number };
  computeEdgeGeometries: (useOverrides: boolean) => ComputedEdgeGeometry[];
  isMiniMapVisible: boolean;
  zoomLabelEl: HTMLSpanElement | null;
  syncZoomState: (zoom: number, nodesCount: number) => void;
}) {
  const width = container.clientWidth;
  const height = container.clientHeight;
  if (width === 0 || height === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const targetW = Math.floor(width * dpr);
    const targetH = Math.floor(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const isDark =
      document.documentElement.getAttribute("data-theme") === "dark";
    const palette = readErCanvasColors();
    const hasLiveDrag = livePosOverrides.size > 0;

    // 1. Hardware-tiled CSS radial-gradient dot grid (0 canvas draw calls!)
    const gridGap = Math.max(10, Math.round(22 * vp.zoom));
    container.style.backgroundSize = `${gridGap}px ${gridGap}px`;
    container.style.backgroundPosition = `${Math.round(vp.x)}px ${Math.round(vp.y)}px`;
    if (zoomLabelEl) {
      zoomLabelEl.textContent = `${Math.round(vp.zoom * 100)}%`;
    }
    if (!hasLiveDrag) {
      syncZoomState(vp.zoom, nodesCount);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    // Enter World Coordinate Space
    ctx.translate(vp.x, vp.y);
    ctx.scale(vp.zoom, vp.zoom);

    const minVisX = -vp.x / vp.zoom - 120;
    const minVisY = -vp.y / vp.zoom - 120;
    const maxVisX = (width - vp.x) / vp.zoom + 120;
    const maxVisY = (height - vp.y) / vp.zoom + 120;

    // 2. Draw AI / Semantic Domain Regions (Background Cluster Frames)
    for (const reg of domainRegions) {
      if (
        reg.x + reg.width < minVisX ||
        reg.x > maxVisX ||
        reg.y + reg.height < minVisY ||
        reg.y > maxVisY
      ) {
        continue;
      }

      drawRoundedRectPath(ctx, reg.x, reg.y, reg.width, reg.height, 16);
      ctx.fillStyle = isDark ? `${reg.color}10` : `${reg.color}0a`;
      ctx.fill();
      ctx.lineWidth = 1.5 / Math.max(0.35, vp.zoom);
      ctx.strokeStyle = isDark ? `${reg.color}40` : `${reg.color}35`;
      ctx.setLineDash([8, 6]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Domain Title Pill
      const pillHeight = 28;
      const labelText = `${reg.name} (${reg.tableCount})`;
      ctx.font = "600 11px system-ui, -apple-system, sans-serif";
      const textWidth = ctx.measureText(labelText).width;
      const pillWidth = textWidth + 24;

      drawRoundedRectPath(
        ctx,
        reg.x + 16,
        reg.y + 12,
        pillWidth,
        pillHeight,
        8
      );
      ctx.fillStyle = isDark ? `${reg.color}28` : `${reg.color}1c`;
      ctx.fill();
      ctx.strokeStyle = `${reg.color}55`;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = reg.color;
      ctx.textBaseline = "middle";
      ctx.fillText(labelText, reg.x + 28, reg.y + 12 + pillHeight / 2);
    }

    // 3. Draw Relationship Edges
    const hasActiveFilter = Boolean(activeHoveredId || selectedEdgeId);

    // FAST PATH: During pan/zoom/idle (no live node drag & no hover/selection filter),
    // draw all edges in 2 native Path2D calls!
    if (!hasLiveDrag && !hasActiveFilter && batchedEdgePaths) {
      ctx.save();
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1.8;

      if (batchedEdgePaths.hasSql) {
        ctx.setLineDash([]);
        ctx.strokeStyle = palette.edge;
        ctx.fillStyle = palette.edge;
        ctx.stroke(batchedEdgePaths.sqlStroke);
        ctx.fill(batchedEdgePaths.sqlArrow);
      }

      if (batchedEdgePaths.hasVirtual) {
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = palette.virtual;
        ctx.fillStyle = palette.virtual;
        ctx.stroke(batchedEdgePaths.virtualStroke);
        ctx.setLineDash([]);
        ctx.fill(batchedEdgePaths.virtualArrow);
      }

      if (batchedEdgePaths.hasInferred) {
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = palette.inferred;
        ctx.fillStyle = palette.inferred;
        ctx.stroke(batchedEdgePaths.inferredStroke);
        ctx.setLineDash([]);
        ctx.fill(batchedEdgePaths.inferredArrow);
      }

      ctx.restore();
    } else {
      // Interactive path (during node drag or hover/edge highlight)
      const geoms = hasLiveDrag
        ? computeEdgeGeometries(true)
        : staticEdgeGeometries;

      for (const g of geoms) {
        const minEx = Math.min(g.sx, g.tx) - 80;
        const maxEx = Math.max(g.sx, g.tx) + 80;
        const minEy = Math.min(g.sy, g.ty) - 80;
        const maxEy = Math.max(g.sy, g.ty) + 80;
        if (
          maxEx < minVisX ||
          minEx > maxVisX ||
          maxEy < minVisY ||
          minEy > maxVisY
        ) {
          continue;
        }

        const isSelected = selectedEdgeId === g.id;
        const isConnectedHover =
          Boolean(activeHoveredId) &&
          (g.source === activeHoveredId || g.target === activeHoveredId);
        const isHighlighted = isSelected || isConnectedHover;
        const isDimmed = hasActiveFilter && !isHighlighted;

        ctx.save();
        ctx.globalAlpha = isDimmed ? 0.18 : 0.92;
        ctx.strokeStyle = isHighlighted
          ? palette.highlight
          : palette[g.color as keyof typeof palette];
        ctx.lineWidth = isHighlighted ? 2.8 : 1.8;

        if (g.isDashed) {
          ctx.setLineDash([6, 4]);
        }

        ctx.beginPath();
        ctx.moveTo(g.sx, g.sy);

        if (edgeStyle === "straight") {
          ctx.lineTo(g.tx, g.ty);
        } else if (edgeStyle === "bezier") {
          const dirS = g.sourceSide === "right" ? 1 : -1;
          const dirT = g.targetSide === "right" ? 1 : -1;
          const offset = Math.max(
            50,
            Math.min(180, Math.abs(g.tx - g.sx) * 0.45)
          );
          ctx.bezierCurveTo(
            g.sx + dirS * offset,
            g.sy,
            g.tx + dirT * offset,
            g.ty,
            g.tx,
            g.ty
          );
        } else {
          const dirS = g.sourceSide === "right" ? 1 : -1;
          if (g.sourceSide !== g.targetSide) {
            const midX = (g.sx + g.tx) / 2;
            ctx.lineTo(midX, g.sy);
            ctx.lineTo(midX, g.ty);
            ctx.lineTo(g.tx, g.ty);
          } else {
            const outerX =
              dirS > 0
                ? Math.max(g.sx, g.tx) + 32
                : Math.min(g.sx, g.tx) - 32;
            ctx.lineTo(outerX, g.sy);
            ctx.lineTo(outerX, g.ty);
            ctx.lineTo(g.tx, g.ty);
          }
        }
        ctx.stroke();

        ctx.setLineDash([]);
        const arrowDir = g.targetSide === "left" ? -1 : 1;
        const arrowLen = 7;
        const arrowHalfH = 4.2;
        ctx.fillStyle = isHighlighted
          ? palette.highlight
          : palette[g.color as keyof typeof palette];
        ctx.beginPath();
        ctx.moveTo(g.tx, g.ty);
        ctx.lineTo(g.tx + arrowDir * arrowLen, g.ty - arrowHalfH);
        ctx.lineTo(g.tx + arrowDir * arrowLen, g.ty + arrowHalfH);
        ctx.closePath();
        ctx.fill();

        ctx.restore();
      }
    }

    // 5. Draw interactive draft connection line if dragging from a column dot
    const draft = connectDraft;
    if (draft) {
      ctx.save();
      ctx.strokeStyle = palette.highlight;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(draft.startX, draft.startY);
      ctx.lineTo(draft.currX, draft.currY);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // 6. Update lightweight MiniMap canvas (168x108)
    if (mini && nodes.length > 0 && isMiniMapVisible) {
      const mw = mini.width;
      const mh = mini.height;
      const mctx = mini.getContext("2d");
      if (mctx) {
        mctx.clearRect(0, 0, mw, mh);
        const { minX, minY, maxX, maxY } = staticWorldBounds;
        const worldW = Math.max(1, maxX - minX);
        const worldH = Math.max(1, maxY - minY);
        const scale = Math.min(mw / worldW, mh / worldH);
        const offX = (mw - worldW * scale) / 2;
        const offY = (mh - worldH * scale) / 2;

        // Draw domain region outlines on MiniMap
        for (const r of domainRegions) {
          const rx = offX + (r.x - minX) * scale;
          const ry = offY + (r.y - minY) * scale;
          const rw = Math.max(4, r.width * scale);
          const rh = Math.max(4, r.height * scale);
          mctx.fillStyle = `${r.color}18`;
          mctx.fillRect(rx, ry, rw, rh);
        }

        for (const n of nodes) {
          const p = livePosOverrides.get(n.id) || n.position;
          const meta = nodeMetaMap.get(n.id);
          const rx = offX + (p.x - minX) * scale;
          const ry = offY + (p.y - minY) * scale;
          const rw = Math.max(3, (meta?.width || NODE_MIN_WIDTH) * scale);
          const rh = Math.max(2, (meta?.height || 200) * scale);
          mctx.fillStyle = meta?.color || palette.node;
          mctx.fillRect(rx, ry, rw, rh);
        }

        // Viewport rectangle clamped inside minimap canvas bounds
        const vx = offX + (-vp.x / vp.zoom - minX) * scale;
        const vy = offY + (-vp.y / vp.zoom - minY) * scale;
        const vw = (width / vp.zoom) * scale;
        const vh = (height / vp.zoom) * scale;
        const cx1 = Math.max(1.5, Math.min(mw - 1.5, vx));
        const cy1 = Math.max(1.5, Math.min(mh - 1.5, vy));
        const cx2 = Math.max(1.5, Math.min(mw - 1.5, vx + vw));
        const cy2 = Math.max(1.5, Math.min(mh - 1.5, vy + vh));
        if (cx2 - cx1 >= 2 && cy2 - cy1 >= 2) {
          mctx.strokeStyle = palette.highlight;
          mctx.lineWidth = 1.5;
          mctx.strokeRect(cx1, cy1, cx2 - cx1, cy2 - cy1);
        }
      }
    }
}
