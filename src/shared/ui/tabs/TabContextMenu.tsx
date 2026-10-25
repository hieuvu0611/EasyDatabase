import { useEffect, type ElementType } from "react";

export interface TabMenuItem {
  key: string;
  label: string;
  icon?: ElementType;
  iconColor?: string;
  disabled?: boolean;
  onSelect: () => void;
  /** Draws a divider above this item. */
  separated?: boolean;
}

const DEFAULT_KEY_COLOR: Record<string, string> = {
  rename: "var(--icon-amber)",
  duplicate: "var(--icon-teal)",
  copy: "var(--icon-teal)",
  pin: "var(--icon-amber)",
  close: "var(--icon-red)",
  all: "var(--icon-red)",
};

interface TabContextMenuProps {
  x: number;
  y: number;
  items: TabMenuItem[];
  onClose: () => void;
}

export function TabContextMenu({ x, y, items, onClose }: TabContextMenuProps) {
  // Close on outside click, another context menu, or Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("click", onClose);
    window.addEventListener("contextmenu", onClose);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("click", onClose);
      window.removeEventListener("contextmenu", onClose);
      window.removeEventListener("keydown", handleKey);
    };
  }, [onClose]);

  return (
    <div
      role="menu"
      style={{ top: y, left: x }}
      className="fixed z-50 bg-elevated border border-border rounded-[var(--radius-md)] shadow-2xl py-1 min-w-[200px] anim-pop select-none"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map(({ key, label, icon: Icon, iconColor, disabled, onSelect, separated }) => (
        <div key={key}>
          {separated && <div className="my-1 border-t border-border/50" />}
          <button
            role="menuitem"
            disabled={disabled}
            onClick={() => {
              onSelect();
              onClose();
            }}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-fg hover:bg-hover transition-colors text-left cursor-pointer disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
          >
            {Icon ? (
              <Icon
                size={15}
                className="shrink-0"
                style={{ color: iconColor ?? DEFAULT_KEY_COLOR[key] ?? "var(--text-secondary)" }}
              />
            ) : (
              <span className="w-[15px]" />
            )}
            <span>{label}</span>
          </button>
        </div>
      ))}
    </div>
  );
}
