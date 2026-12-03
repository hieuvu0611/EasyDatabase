import { useState, useCallback, useEffect, useMemo, useSyncExternalStore, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog, Menu, TabBar, type MenuEntry, type WorkspaceTab, type Env } from "../../shared/ds";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { useConnectionStore } from "../connection/connectionStore";
import { useTranslation } from "../../hooks/useTranslation";
import { useToast } from "../../shared/ds";
import { useTabDrag } from "../../shared/ui/tabs/useTabDrag";
import { idsToClose, type CloseMode } from "../../shared/ui/tabs/tabOps";
import { getTabContextBadge, type TabConnectionInfo } from "./workspaceObjects";
import { getUnsavedWorkVersion, hasUnsavedWork, subscribeUnsavedWork } from "./unsavedWork";

const MIDDLE_BUTTON = 1;

function toEnv(tag?: string): Env | undefined {
  if (tag === "production" || tag === "staging") return tag;
  if (tag === "dev" || tag === "development") return "development";
  return undefined;
}

function toKind(o: OpenObject): WorkspaceTab["kind"] {
  return o.type === "sql-console" || o.type === "er-diagram" || o.type === "compare-sync" ? o.type : "table";
}

export function WorkspaceTabBar() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const openObjects = useWorkspaceStore((s) => s.openObjects);
  const activeObjectId = useWorkspaceStore((s) => s.activeObjectId);
  const setActiveObject = useWorkspaceStore((s) => s.setActiveObject);
  const closeObjects = useWorkspaceStore((s) => s.closeObjects);
  const moveObject = useWorkspaceStore((s) => s.moveObject);
  const togglePinObject = useWorkspaceStore((s) => s.togglePinObject);
  const savedConnections = useConnectionStore((s) => s.savedConnections);
  const activeConnections = useConnectionStore((s) => s.activeConnections);
  const setActiveConnectionId = useConnectionStore((s) => s.setActiveConnectionId);
  const unsavedVersion = useSyncExternalStore(subscribeUnsavedWork, getUnsavedWorkVersion);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [pendingClose, setPendingClose] = useState<string[] | null>(null);
  const { dragProps } = useTabDrag(moveObject);
  const closeMenu = useCallback(() => setMenu(null), []);

  const tabConnections = useMemo<TabConnectionInfo[]>(() => {
    const map = new Map<string, TabConnectionInfo>();
    for (const c of savedConnections) {
      map.set(c.id, {
        id: c.id,
        name: c.name,
        database: c.database,
        host: c.host,
        port: c.port,
        environment: c.advanced?.environment_tag,
        color: c.advanced?.environment_color,
      });
    }
    for (const a of activeConnections) {
      const existing = map.get(a.id);
      map.set(a.id, {
        id: a.id,
        name: a.name || existing?.name || "",
        database: existing?.database,
        host: existing?.host,
        port: existing?.port,
        environment: existing?.environment,
        color: existing?.color,
      });
    }
    return Array.from(map.values());
  }, [savedConnections, activeConnections]);

  const close = (id: string, mode: CloseMode) => {
    const ids = idsToClose(openObjects, id, mode);
    if (hasUnsavedWork(ids)) setPendingClose(ids);
    else closeObjects(ids);
  };

  const select = (id: string) => {
    const o = openObjects.find((x) => x.id === id);
    if (!o) return;
    setActiveObject(o.id);
    if (o.connId) setActiveConnectionId(o.connId);
  };

  const tabs = useMemo<WorkspaceTab[]>(
    () =>
      openObjects.map((o) => {
        const conn = tabConnections.find((c) => c.id === o.connId);
        return {
          id: o.id,
          kind: toKind(o),
          title: o.label,
          subtitle: getTabContextBadge(o, openObjects, tabConnections, activeConnections.length) ?? undefined,
          dirty: unsavedVersion >= 0 && hasUnsavedWork([o.id]),
          env: toEnv(conn?.environment),
          pinned: o.pinned,
        };
      }),
    [openObjects, tabConnections, activeConnections.length, unsavedVersion]
  );

  const menuItems = (o: OpenObject): MenuEntry[] => {
    const index = openObjects.findIndex((x) => x.id === o.id);
    return [
      { label: o.pinned ? t("tabUnpin") : t("tabPin"), icon: "pin", onSelect: () => togglePinObject(o.id) },
      {
        label: t("tabCopyName"),
        icon: "copy",
        onSelect: () => navigator.clipboard.writeText(o.label).then(() => toast(t("copiedNameSuccess"), "success")),
      },
      { separator: true },
      { label: t("tabClose"), icon: "x", onSelect: () => close(o.id, "self") },
      { label: t("tabCloseOthers"), disabled: idsToClose(openObjects, o.id, "others").length === 0, onSelect: () => close(o.id, "others") },
      { label: t("tabCloseRight"), disabled: index === openObjects.length - 1, onSelect: () => close(o.id, "right") },
      { label: t("tabCloseAll"), icon: "x-circle", danger: true, onSelect: () => close(o.id, "all") },
    ];
  };

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: globalThis.MouseEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest?.(".ed-menu")) closeMenu();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", closeMenu);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", closeMenu);
    };
  }, [menu, closeMenu]);

  const tabProps = (id: string) => ({
    ...dragProps(id),
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const left = Math.max(8, Math.min(e.clientX, window.innerWidth - 228));
      const top = Math.max(8, Math.min(e.clientY, window.innerHeight - 240));
      setMenu({ x: left, y: top, id });
    },
    onAuxClick: (e: MouseEvent) => {
      if (e.button === MIDDLE_BUTTON) {
        const target = openObjects.find((x) => x.id === id);
        if (!target?.pinned) close(id, "self");
      }
    },
  });

  const menuObject = menu && openObjects.find((o) => o.id === menu.id);
  const anchorId = activeObjectId ?? openObjects[0]?.id ?? "";

  return (
    <>
      <TabBar
        tabs={tabs}
        activeId={activeObjectId ?? ""}
        onSelect={select}
        onClose={(id) => close(id, "self")}
        onCloseOthers={() => close(anchorId, "others")}
        onCloseAll={() => close(anchorId, "all")}
        tabProps={tabProps}
      />
      {menu && menuObject
        ? createPortal(
            <Menu
              items={menuItems(menuObject)}
              onClose={closeMenu}
              style={{ position: "fixed", left: menu.x, top: menu.y, maxHeight: "calc(100vh - 16px)", overflowY: "auto" }}
            />,
            document.body,
          )
        : null}
      {pendingClose && <ConfirmDialog open title={t("workspaceUnsavedTitle")} subtitle={t("workspaceUnsavedDesc")}
        confirmLabel={t("tabDiscardBtn")} cancelLabel={t("cancelButton")}
        onCancel={() => setPendingClose(null)} onConfirm={() => { closeObjects(pendingClose); setPendingClose(null); }} />}
    </>
  );
}
