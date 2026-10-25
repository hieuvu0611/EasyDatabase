/** Pure 2D-canvas geometry helpers for the ER diagram (edge paths, hit testing). */

export interface ComputedEdgeGeometry {
  id: string;
  source: string;
  target: string;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  sourceSide: "left" | "right";
  targetSide: "left" | "right";
  color: string;
  isDashed: boolean;
  isInferred: boolean;
  isVirtual: boolean;
}

export function appendEdgeToPath(
  strokePath: Path2D | CanvasRenderingContext2D,
  arrowPath: Path2D | CanvasRenderingContext2D,
  g: ComputedEdgeGeometry,
  edgeStyle: "smoothstep" | "bezier" | "straight"
) {
  strokePath.moveTo(g.sx, g.sy);
  if (edgeStyle === "straight") {
    strokePath.lineTo(g.tx, g.ty);
  } else if (edgeStyle === "bezier") {
    const dirS = g.sourceSide === "right" ? 1 : -1;
    const dirT = g.targetSide === "right" ? 1 : -1;
    const offset = Math.max(50, Math.min(180, Math.abs(g.tx - g.sx) * 0.45));
    strokePath.bezierCurveTo(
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
      strokePath.lineTo(midX, g.sy);
      strokePath.lineTo(midX, g.ty);
      strokePath.lineTo(g.tx, g.ty);
    } else {
      const outerX =
        dirS > 0 ? Math.max(g.sx, g.tx) + 32 : Math.min(g.sx, g.tx) - 32;
      strokePath.lineTo(outerX, g.sy);
      strokePath.lineTo(outerX, g.ty);
      strokePath.lineTo(g.tx, g.ty);
    }
  }

  const arrowDir = g.targetSide === "left" ? -1 : 1;
  const arrowLen = 7;
  const arrowHalfH = 4.2;
  arrowPath.moveTo(g.tx, g.ty);
  arrowPath.lineTo(g.tx + arrowDir * arrowLen, g.ty - arrowHalfH);
  arrowPath.lineTo(g.tx + arrowDir * arrowLen, g.ty + arrowHalfH);
  arrowPath.closePath();
}

export function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return (px - projX) * (px - projX) + (py - projY) * (py - projY);
}

export function hitTestEdgeGeometry(
  worldX: number,
  worldY: number,
  g: ComputedEdgeGeometry,
  edgeStyle: "smoothstep" | "bezier" | "straight",
  thresholdSq: number
): boolean {
  if (edgeStyle === "straight") {
    return (
      pointToSegmentDistSq(worldX, worldY, g.sx, g.sy, g.tx, g.ty) <=
      thresholdSq
    );
  }

  if (edgeStyle === "bezier") {
    const dirS = g.sourceSide === "right" ? 1 : -1;
    const dirT = g.targetSide === "right" ? 1 : -1;
    const offset = Math.max(50, Math.min(180, Math.abs(g.tx - g.sx) * 0.45));
    const c1x = g.sx + dirS * offset;
    const c1y = g.sy;
    const c2x = g.tx + dirT * offset;
    const c2y = g.ty;

    let prevX = g.sx;
    let prevY = g.sy;
    const steps = 8;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      const x =
        u * u * u * g.sx +
        3 * u * u * t * c1x +
        3 * u * t * t * c2x +
        t * t * t * g.tx;
      const y =
        u * u * u * g.sy +
        3 * u * u * t * c1y +
        3 * u * t * t * c2y +
        t * t * t * g.ty;
      if (
        pointToSegmentDistSq(worldX, worldY, prevX, prevY, x, y) <= thresholdSq
      ) {
        return true;
      }
      prevX = x;
      prevY = y;
    }
    return false;
  }

  // smoothstep
  const dirS = g.sourceSide === "right" ? 1 : -1;
  const turnX =
    g.sourceSide !== g.targetSide
      ? (g.sx + g.tx) / 2
      : dirS > 0
      ? Math.max(g.sx, g.tx) + 32
      : Math.min(g.sx, g.tx) - 32;

  const d1 = pointToSegmentDistSq(worldX, worldY, g.sx, g.sy, turnX, g.sy);
  const d2 = pointToSegmentDistSq(worldX, worldY, turnX, g.sy, turnX, g.ty);
  const d3 = pointToSegmentDistSq(worldX, worldY, turnX, g.ty, g.tx, g.ty);
  return Math.min(d1, d2, d3) <= thresholdSq;
}

export function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

