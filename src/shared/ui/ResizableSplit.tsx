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

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragging.current = true;
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const nextWidth = Math.min(max, Math.max(min, e.clientX));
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
    <div className="flex flex-1 overflow-hidden">
      <div style={{ width: localWidth }} className="flex-shrink-0 flex flex-col border-r border-border bg-surface overflow-hidden">
        {left}
      </div>
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stop}
        onPointerCancel={stop}
        onDoubleClick={() => {
          setLocalWidth(DEFAULT_WIDTH);
          currentWidthRef.current = DEFAULT_WIDTH;
          onLeftWidthChange(DEFAULT_WIDTH);
        }}
        className="w-1 cursor-col-resize bg-border/0 hover:bg-accent/50 active:bg-accent transition-colors duration-[var(--dur-fast)]"
      />
      <div className="flex-1 flex flex-col overflow-hidden bg-bg">{right}</div>
    </div>
  );
}
