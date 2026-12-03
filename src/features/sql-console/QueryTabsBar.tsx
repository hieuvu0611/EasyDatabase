import { useState, useCallback, useEffect, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { X, FileCode, Pin, PinOff, CopyPlus } from "lucide-react";
import { Alert, Button, IconButton, Input, Menu, type MenuEntry } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { useTabDrag } from "../../shared/ui/tabs/useTabDrag";
import { idsToClose, type CloseMode } from "../../shared/ui/tabs/tabOps";

export interface QueryTab {
  id: string;
  title: string;
  query: string;
  isModified: boolean;
  pinned?: boolean;
}

interface QueryTabsBarProps {
  tabs: QueryTab[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onAddTab: () => void;
  onCloseTabs: (ids: string[]) => void;
  onRenameTab: (id: string, title: string) => void;
  onMoveTab: (fromId: string, toId: string) => void;
  onTogglePin: (id: string) => void;
  onDuplicateTab: (id: string) => void;
}

const MIDDLE_BUTTON = 1;

const hasUnsavedWork = (tab: QueryTab) => tab.isModified;

export function QueryTabsBar({
  tabs,
  activeTabId,
  onSelectTab,
  onAddTab,
  onCloseTabs,
  onRenameTab,
  onMoveTab,
  onTogglePin,
  onDuplicateTab,
}: QueryTabsBarProps) {
  const { t } = useTranslation();
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [pendingClose, setPendingClose] = useState<string[] | null>(null);
  const { dragId, overId, dragProps } = useTabDrag(onMoveTab);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    if (!menu) return;
    const onDown = (ev: globalThis.MouseEvent) => {
      if ((ev.target as HTMLElement | null)?.closest(".ed-menu")) return;
      closeMenu();
    };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") closeMenu(); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", closeMenu);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", closeMenu);
    };
  }, [menu, closeMenu]);

  const requestClose = (id: string, mode: CloseMode) => {
    const ids = idsToClose(tabs, id, mode);
    if (ids.length === 0) return;
    const needsConfirm = tabs.some((tab) => ids.includes(tab.id) && hasUnsavedWork(tab));
    if (needsConfirm) setPendingClose(ids);
    else onCloseTabs(ids);
  };

  const startRename = (tab: QueryTab) => {
    setEditingId(tab.id);
    setDraftTitle(tab.title);
  };

  const commitRename = () => {
    const title = draftTitle.trim();
    if (editingId && title) onRenameTab(editingId, title);
    setEditingId(null);
  };

  const menuItems = (tab: QueryTab): MenuEntry[] => {
    const index = tabs.findIndex((x) => x.id === tab.id);
    return [
      { label: t("tabRename"), icon: "pencil", onSelect: () => startRename(tab) },
      { label: t("tabDuplicate"), icon: <CopyPlus size={16} />, onSelect: () => onDuplicateTab(tab.id) },
      { label: tab.pinned ? t("tabUnpin") : t("tabPin"), icon: tab.pinned ? <PinOff size={16} /> : <Pin size={16} />, onSelect: () => onTogglePin(tab.id) },
      { separator: true },
      { label: t("tabClose"), icon: "x", onSelect: () => requestClose(tab.id, "self") },
      { label: t("tabCloseOthers"), disabled: idsToClose(tabs, tab.id, "others").length === 0, onSelect: () => requestClose(tab.id, "others") },
      { label: t("tabCloseRight"), disabled: index === tabs.length - 1, onSelect: () => requestClose(tab.id, "right") },
      { label: t("tabCloseAll"), icon: "x-circle", danger: true, onSelect: () => requestClose(tab.id, "all") },
    ];
  };

  const openMenu = (e: MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 228)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 260)),
      id,
    });
  };

  const menuTab = menu && tabs.find((tab) => tab.id === menu.id);

  return (
    <div className="shrink-0 border-b border-[var(--separator)] bg-[var(--canvas)]">
      <div className="flex items-center gap-1 px-2 py-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab) => {
          const isActive = activeTabId === tab.id;
          return (
            <div
              key={tab.id}
              {...(editingId === tab.id ? {} : dragProps(tab.id))}
              onClick={() => onSelectTab(tab.id)}
              onDoubleClick={() => startRename(tab)}
              onContextMenu={(e) => openMenu(e, tab.id)}
              onAuxClick={(e) => {
                if (e.button === MIDDLE_BUTTON && !tab.pinned) requestClose(tab.id, "self");
              }}
              title={tab.title}
              className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-[var(--radius-control-sm)] border transition-colors min-w-0 max-w-[180px] group cursor-pointer ${
                isActive ? "bg-[var(--surface)] border-[var(--separator)] text-[var(--text-primary)] shadow-[var(--shadow-control)]" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--hover)]"
              } ${dragId === tab.id ? "opacity-50" : ""} ${overId === tab.id && dragId !== tab.id ? "ring-1 ring-[var(--accent)]" : ""}`}
            >
              <FileCode size={16} className="shrink-0" style={{ color: "var(--icon-teal)" }} />
              {editingId === tab.id ? (
                <Input
                  autoFocus
                  size="sm"
                  className="min-w-0 w-28"
                  value={draftTitle}
                  aria-label={t("tabRename")}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onBlur={commitRename}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    if (e.key === "Escape") setEditingId(null);
                  }}
                />
              ) : (
                <span className="truncate">{tab.title}</span>
              )}
              {tab.isModified && <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-[var(--accent)]" title={t("sqlUnsavedDot")} />}
              {tab.pinned ? (
                <IconButton
                  size="sm"
                  icon={<Pin size={16} className="rotate-45" style={{ color: "var(--icon-amber)" }} />}
                  label={t("tabUnpin")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePin(tab.id);
                  }}
                />
              ) : (
                tabs.length > 1 && (
                  <IconButton
                    size="sm"
                    icon={<X size={18} />}
                    label={t("tabClose")}
                    className={`${isActive ? "opacity-100" : "opacity-0"} group-hover:opacity-100 focus-visible:opacity-100`}
                    onClick={(e) => {
                      e.stopPropagation();
                      requestClose(tab.id, "self");
                    }}
                  />
                )
              )}
            </div>
          );
        })}
        <IconButton size="sm" icon="plus" label={t("sqlNewTabTip")} onClick={onAddTab} />
      </div>
      {pendingClose && (
        <div className="px-3 py-1.5 border-t border-[var(--separator)]">
          <Alert
            tone="warning"
            compact
            actions={
              <>
                <Button size="sm" onClick={() => setPendingClose(null)}>{t("cancelButton")}</Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    onCloseTabs(pendingClose);
                    setPendingClose(null);
                  }}
                >
                  {t("tabDiscardBtn")}
                </Button>
              </>
            }
          >
            {t("tabUnsavedConfirm")}
          </Alert>
        </div>
      )}
      {menu && menuTab
        ? createPortal(
            <Menu
              items={menuItems(menuTab)}
              onClose={closeMenu}
              style={{
                position: "fixed",
                left: menu.x,
                top: menu.y,
                maxHeight: "calc(100vh - 16px)",
                overflowY: "auto",
              }}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
