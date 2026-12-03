import { useState, useEffect, useRef, type ReactNode, type PointerEvent } from "react";
import { useTranslation } from "../../hooks/useTranslation";

interface ResizableSplitProps {
  left: ReactNode;
  right: ReactNode;
  leftWidth: number;
  onLeftWidthChange: (width: number) => void;
  min?: number;
  max?: number;
}

const DEFAULT_WIDTH = 280;
const MIN_RIGHT_WIDTH = 320;
const NARROW_VIEWPORT = 900;
const MIN_NARROW_RIGHT_WIDTH = 480;

export function ResizableSplit({ left, right, leftWidth, onLeftWidthChange, min = 200, max = 520 }: ResizableSplitProps) {
  const { t } = useTranslation();
  const [localWidth, setLocalWidth] = useState(leftWidth);
  const [viewportW, setViewportW] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1280));
  const dragging = useRef(false);
  const currentWidthRef = useRef(leftWidth);

  useEffect(() => {
    if (!dragging.current) {
      setLocalWidth(leftWidth);
      currentWidthRef.current = leftWidth;
    }
  }, [leftWidth]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth > 0) setViewportW(window.innerWidth);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const clampWidth = (raw: number) => {
    const viewportCap =
      viewportW <= NARROW_VIEWPORT
        ? Math.max(min, Math.min(Math.floor(viewportW * 0.28), viewportW - MIN_NARROW_RIGHT_WIDTH))
        : Math.max(min, viewportW - MIN_RIGHT_WIDTH);
    return Math.min(max, viewportCap, Math.max(min, raw));
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragging.current = true;
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const nextWidth = clampWidth(e.clientX);
    currentWidthRef.current = nextWidth;
    setLocalWidth(nextWidth);
  };

  const stop = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    try {
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    onLeftWidthChange(currentWidthRef.current);
  };

  return (
    <div className="flex flex-1 min-w-0 min-h-0 overflow-hidden">
      <div style={{ width: clampWidth(localWidth) }} className="shrink-0 flex flex-col bg-[var(--canvas)] overflow-hidden min-h-0">
        {left}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("shellResizeSidebar")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stop}
        onPointerCancel={stop}
        onDoubleClick={() => {
          setLocalWidth(DEFAULT_WIDTH);
          currentWidthRef.current = DEFAULT_WIDTH;
          onLeftWidthChange(DEFAULT_WIDTH);
        }}
        className="relative w-px shrink-0 bg-[var(--separator)] cursor-col-resize select-none"
      >
        <div className="absolute inset-y-0 -left-1 -right-1 z-[var(--z-canvas-overlay)] hover:bg-[var(--accent)]/45 active:bg-[var(--accent)] transition-colors duration-[var(--motion-fast)]" />
      </div>
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[var(--surface)]">{right}</div>
    </div>
  );
}
