import type { CSSProperties, ReactNode } from "react";
import { cx } from "./cx";
import { Divider } from "./Divider";

export interface ToolbarProps {
  label?: string;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}

function ToolbarRoot({ label, children, className, style }: ToolbarProps) {
  return (
    <div role="toolbar" aria-label={label} className={cx("ed-toolbar", className)} style={style}>
      {children}
    </div>
  );
}

function ToolbarGroup({ grouped, label, children }: { grouped?: boolean; label?: string; children?: ReactNode }) {
  return (
    <div className={cx("ed-toolbar-group", grouped && "is-grouped")} role="group" aria-label={label}>
      {children}
    </div>
  );
}

function ToolbarGrow({ children, className, style }: { children?: ReactNode; className?: string; style?: CSSProperties }) {
  return <div className={cx("ed-toolbar-grow", className)} style={style}>{children}</div>;
}

function ToolbarSpacer() {
  return <div className="ed-toolbar-spacer" />;
}

function ToolbarDivider() {
  return <Divider vertical />;
}

export const Toolbar = Object.assign(ToolbarRoot, {
  Group: ToolbarGroup,
  Grow: ToolbarGrow,
  Spacer: ToolbarSpacer,
  Divider: ToolbarDivider,
});
