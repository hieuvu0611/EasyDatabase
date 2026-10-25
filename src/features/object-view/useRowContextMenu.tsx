import { useEffect, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Menu, type MenuEntry } from "../../shared/ds";

interface OpenMenu {
  x: number;
  y: number;
  items: MenuEntry[];
}

/** Right-click menu for table rows (ds Menu in a portal; closes on outside click / Escape). */
export function useRowContextMenu() {
  const [menu, setMenu] = useState<OpenMenu | null>(null);

  useEffect(() => {
    if (!menu) return;
    const out = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.(".ed-menu")) setMenu(null);
    };
    document.addEventListener("mousedown", out);
    return () => document.removeEventListener("mousedown", out);
  }, [menu]);

  const open = (e: MouseEvent, items: MenuEntry[]) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const node = menu
    ? createPortal(
        <Menu items={menu.items} onClose={() => setMenu(null)} style={{ position: "fixed", left: menu.x, top: menu.y }} />,
        document.body,
      )
    : null;

  return { open, node };
}
