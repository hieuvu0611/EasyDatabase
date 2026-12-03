import { useState, useEffect, useRef, type ReactNode, type PointerEvent } from "react";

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

export function ResizableSplit({ left, right, leftWidth, onLeftWidthChange, min = 200, max = 520 }: ResizableSplitProps) {
  const [localWidth, setLocalWidth] = useState(leftWidth);
  const dragging = useRef(false);
  const currentWidthRef = useRef(leftWidth);

  useEffect(() => {
    if (!dragging.current) {
      setLocalWidth(leftWidth);
      currentWidthRef.current = leftWidth;
    }
  }, [leftWidth]);

  const clampWidth = (raw: number) => {
    const viewportCap = typeof window !== "undefined" ? Math.max(min, window.innerWidth - MIN_RIGHT_WIDTH) : max;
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
        aria-label="Resize sidebar"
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
