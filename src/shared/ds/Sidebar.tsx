import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import type { IconRef } from "./types";

export interface SidebarProps {
  label?: string;
  collapsed?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export interface SidebarItemProps {
  icon: IconRef;
  label: string;
  meta?: ReactNode;
  current?: boolean;
  disabled?: boolean;
  collapsed?: boolean;
  iconSize?: number;
  onClick?: () => void;
}

export function Sidebar({ label, collapsed, className, style, children }: SidebarProps) {
  const { t } = useTranslation();
  return (
    <nav className={cx("ed-sidebar", collapsed && "is-collapsed", className)} aria-label={label || t("dsDataSidebar")} style={style}>
      {children}
    </nav>
  );
}

export function SidebarItem({ icon, label, meta, current, disabled, collapsed, iconSize, onClick }: SidebarItemProps) {
  return (
    <button
      type="button"
      className="ed-sidebar-item"
      aria-current={current ? "page" : undefined}
      disabled={disabled}
      onClick={onClick}
      title={collapsed ? label : undefined}
    >
      {renderIcon(icon, iconSize || 16)}
      <span className="ed-sidebar-label">{label}</span>
      {meta != null ? <span className="ed-sidebar-meta">{meta}</span> : null}
    </button>
  );
}
