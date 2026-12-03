import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import { IconButton } from "./IconButton";
import { MenuButton, type MenuEntry } from "./Menu";
import type { IconRef } from "./types";

export interface ActionItem {
  icon: IconRef;
  label: string;
  shortcut?: string;
  onSelect?: () => void;
  pressed?: boolean;
}

export interface PanelHeaderProps {
  title: ReactNode;
  icon?: IconRef;
  badge?: ReactNode;
  /** priority order; beyond maxActions go to the overflow menu */
  actions?: ActionItem[];
  maxActions?: number;
  className?: string;
  style?: CSSProperties;
}

export function PanelHeader({ title, icon, badge, actions = [], maxActions = 3, className, style }: PanelHeaderProps) {
  const { t } = useTranslation();
  const shown = actions.slice(0, maxActions);
  const overflow: MenuEntry[] = actions.slice(maxActions).map((a) => ({
    label: a.label, icon: a.icon, shortcut: a.shortcut, onSelect: a.onSelect,
  }));
  return (
    <div className={cx("ed-panelhead", className)} style={style}>
      <div className="ed-panelhead-title" title={typeof title === "string" ? title : undefined}>
        {icon ? renderIcon(icon, 16) : null}
        <span>{title}</span>
        {badge}
      </div>
      <div className="ed-panelhead-actions">
        {shown.map((a) => (
          <IconButton key={a.label} icon={a.icon} label={a.label} shortcut={a.shortcut} onClick={a.onSelect} pressed={a.pressed} />
        ))}
        {overflow.length ? <MenuButton icon="more-h" label={t("dsMoreActions")} items={overflow} /> : null}
      </div>
    </div>
  );
}
