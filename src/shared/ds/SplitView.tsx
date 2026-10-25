import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

export interface SplitViewProps {
  start?: ReactNode;
  end?: ReactNode;
  startWidth?: number;
  endWidth?: number;
  startCollapsed?: boolean;
  endCollapsed?: boolean;
  children: ReactNode;
}

const START_MIN = 180;
const START_MAX = 360;
const END_MIN = 280;
const END_MAX = 480;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function SplitView({ start, end, startWidth, endWidth, startCollapsed, endCollapsed, children }: SplitViewProps) {
  const [sw, setSw] = useState(startWidth || 240);
  const [ew, setEw] = useState(endWidth || 320);

  const drag = (which: "start" | "end") => (e: ReactMouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const s0 = sw;
    const e0 = ew;
    const move = (ev: MouseEvent) => {
      const d = ev.clientX - x0;
      if (which === "start") setSw(clamp(s0 + d, START_MIN, START_MAX));
      else setEw(clamp(e0 - d, END_MIN, END_MAX));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div className="ed-split">
      {start && !startCollapsed ? (
        <>
          <div className="ed-split-pane" style={{ width: sw, flex: "none", display: "flex" }}>{start}</div>
          <div className="ed-split-handle" role="separator" aria-orientation="vertical" onMouseDown={drag("start")} />
        </>
      ) : null}
      <div className="ed-split-pane grow">{children}</div>
      {end && !endCollapsed ? (
        <>
          <div className="ed-split-handle" role="separator" aria-orientation="vertical" onMouseDown={drag("end")} />
          <div className="ed-split-pane" style={{ width: ew, flex: "none" }}>{end}</div>
        </>
      ) : null}
    </div>
  );
}
