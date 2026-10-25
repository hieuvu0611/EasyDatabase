import type { CSSProperties, ReactNode } from "react";

export interface WindowFrameProps {
  title: ReactNode;
  subtitle?: ReactNode;
  toolbar?: ReactNode;
  statusBar?: ReactNode;
  height?: number | string;
  style?: CSSProperties;
  children?: ReactNode;
}

/** A framed panel with a header row; window controls are left to the OS, never redrawn. */
export function WindowFrame({ title, subtitle, toolbar, statusBar, height, style, children }: WindowFrameProps) {
  return (
    <div className="ed-window" style={{ height, ...style }}>
      <div className="ed-window-head">
        <div style={{ minWidth: 0 }}>
          <div className="ed-window-title">{title}</div>
          {subtitle ? <div className="ed-window-sub">{subtitle}</div> : null}
        </div>
        <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 8, minWidth: 0, justifyContent: "flex-end" }}>{toolbar}</div>
      </div>
      <div className="ed-window-body">{children}</div>
      {statusBar || null}
    </div>
  );
}
