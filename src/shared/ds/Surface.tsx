import { createElement, type CSSProperties, type ReactNode } from "react";
import { cx } from "./cx";

export interface SurfaceProps {
  /** 0 base · 1 grouped · 2 floating · 3 modal */
  level?: 0 | 1 | 2 | 3;
  secondary?: boolean;
  material?: "glass";
  padding?: number | string;
  as?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

export function Surface({ level = 1, secondary, material, padding, as = "div", className, style, children }: SurfaceProps) {
  return createElement(
    as,
    {
      className: cx("ed-surface", `level-${level}`, secondary && "secondary", material === "glass" && "ed-glass", className),
      style: { padding, ...style },
    },
    children,
  );
}
