import { useCallback, useEffect, useRef, useState, type HTMLAttributes } from "react";
import { Pin } from "lucide-react";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { EnvironmentBadge } from "./EnvironmentBadge";
import { Icon } from "./Icon";
import { MenuButton } from "./Menu";
import type { Env } from "./types";

export interface WorkspaceTab {
  id: string;
  kind: "table" | "sql-console" | "er-diagram" | "compare-sync";
  title: string;
  subtitle?: string;
  status?: "ok" | "connecting" | "error";
  dirty?: boolean;
  env?: Env;
  pinned?: boolean;
}

export interface TabBarProps {
  tabs: WorkspaceTab[];
  activeId: string;
  onSelect?: (id: string) => void;
  onClose?: (id: string) => void;
  onCloseOthers?: () => void;
  onCloseAll?: () => void;
  compact?: boolean;
  /** Extra props per tab (drag-reorder, context menu). */
  tabProps?: (id: string) => HTMLAttributes<HTMLDivElement>;
}

const TAB_ICON: Record<WorkspaceTab["kind"], string> = {
  table: "table", "sql-console": "terminal", "er-diagram": "git-fork", "compare-sync": "arrow-lr",
};
const STATUS_COLOR = { ok: "success", connecting: "warning", error: "destructive" } as const;
const STATUS_KEY = { ok: "dsDataStatusOk", connecting: "dsDataStatusConnecting", error: "dsDataStatusError" } as const;

export function TabBar({ tabs, activeId, onSelect, onClose, onCloseOthers, onCloseAll, compact, tabProps }: TabBarProps) {
  const { t } = useTranslation();
  const scroll = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const updateOverflow = useCallback(() => {
    const el = scroll.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    scroll.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    updateOverflow();
  }, [activeId, tabs.length, compact, updateOverflow]);

  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    el.addEventListener("scroll", updateOverflow, { passive: true });
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(updateOverflow);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener("scroll", updateOverflow);
      ro?.disconnect();
    };
  }, [updateOverflow]);

  return (
    <div className="ed-tabbar">
      <div
        className={cx(
          "ed-tabbar-scroll",
          overflow.left && "has-overflow-left",
          overflow.right && "has-overflow-right",
        )}
        ref={scroll}
        role="tablist"
      >
        {tabs.map((tab) => {
          const on = tab.id === activeId;
          const statusLabel = tab.status ? t(STATUS_KEY[tab.status]) : "";
          return (
            <div
              key={tab.id}
              role="tab"
              tabIndex={on ? 0 : -1}
              aria-selected={on}
              className="ed-tabbar-tab"
              {...tabProps?.(tab.id)}
              title={tab.title + (tab.subtitle ? ` — ${tab.subtitle}` : "")}
              onClick={() => onSelect?.(tab.id)}
              onAuxClick={(e) => { if (e.button === 1 && !tab.pinned && onClose) onClose(tab.id); }}
            >
              {tab.pinned ? (
                <span className="ed-tabbar-close" aria-hidden="true">
                  <Pin size={16} style={{ visibility: "visible", color: "var(--icon-amber)" }} />
                </span>
              ) : (
              <button
                type="button"
                className="ed-tabbar-close"
                aria-label={t("dsDataCloseTab").replace("{name}", tab.title)}
                onClick={(e) => { e.stopPropagation(); onClose?.(tab.id); }}
              >
                {tab.dirty ? <span className="ed-tabbar-dirty" aria-label={t("dsDataUnsavedChanges")} /> : null}
                <Icon name="x" size={18} strokeWidth={2.2} />
              </button>
              )}
              <Icon name={TAB_ICON[tab.kind] || "table"} size={16} />
              <span className="ed-tabbar-name">{tab.title}</span>
              {tab.subtitle && !compact ? <span className="ed-tabbar-sub">{tab.subtitle}</span> : null}
              <span style={{ flex: 1 }} />
              {tab.env === "production" ? <EnvironmentBadge env="production" /> : null}
              {tab.status ? (
                <span
                  className="ed-dot"
                  title={statusLabel}
                  aria-label={t("dsDataConnectionStatus").replace("{status}", statusLabel)}
                  style={{ background: `var(--${STATUS_COLOR[tab.status]})`, width: 6, height: 6 }}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      {/* The all-tabs menu only has something to offer once a tab is open. */}
      {tabs.length > 0 ? (
      <div className="ed-tabbar-end">
        <MenuButton
          trigger={
            <button type="button" className="ed-btn ed-btn-borderless ed-btn-sm" aria-label={t("dsDataAllTabs")}>
              <span>{tabs.length}</span>
              <Icon name="chevron-down" size={16} />
            </button>
          }
          items={[
            ...tabs.map((tab) => ({ label: tab.title, icon: TAB_ICON[tab.kind] || "table", onSelect: () => onSelect?.(tab.id) })),
            { separator: true as const },
            { label: t("dsDataCloseOthers"), onSelect: onCloseOthers },
            { label: t("dsDataCloseAll"), danger: true, onSelect: onCloseAll },
          ]}
        />
      </div>
      ) : null}
    </div>
  );
}
