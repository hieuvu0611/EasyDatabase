import { useState, useCallback, useMemo, type MouseEvent } from "react";
import { Pin, PinOff, Copy, X, XSquare } from "lucide-react";
import { ConfirmDialog, TabBar, type WorkspaceTab, type Env } from "../../shared/ds";
import { useWorkspaceStore, type OpenObject } from "../../stores/workspaceStore";
import { useConnectionStore } from "../connection/connectionStore";
import { useTranslation } from "../../hooks/useTranslation";
import { useToast } from "../../shared/ui/Toast";
import { TabContextMenu, type TabMenuItem } from "../../shared/ui/tabs/TabContextMenu";
import { useTabDrag } from "../../shared/ui/tabs/useTabDrag";
import { idsToClose, type CloseMode } from "../../shared/ui/tabs/tabOps";
import { getTabContextBadge, type TabConnectionInfo } from "./workspaceObjects";
import { hasUnsavedWork } from "./unsavedWork";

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
          env: toEnv(conn?.environment),
          pinned: o.pinned,
        };
      }),
    [openObjects, tabConnections, activeConnections.length]
  );

  const menuItems = (o: OpenObject): TabMenuItem[] => {
    const index = openObjects.findIndex((x) => x.id === o.id);
    return [
      { key: "pin", label: o.pinned ? t("tabUnpin") : t("tabPin"), icon: o.pinned ? PinOff : Pin, onSelect: () => togglePinObject(o.id) },
      {
        key: "copy", label: t("tabCopyName"), icon: Copy,
        onSelect: () => navigator.clipboard.writeText(o.label).then(() => toast(t("copiedNameSuccess"), "success")),
      },
      { key: "close", label: t("tabClose"), icon: X, separated: true, onSelect: () => close(o.id, "self") },
      { key: "others", label: t("tabCloseOthers"), disabled: idsToClose(openObjects, o.id, "others").length === 0, onSelect: () => close(o.id, "others") },
      { key: "right", label: t("tabCloseRight"), disabled: index === openObjects.length - 1, onSelect: () => close(o.id, "right") },
      { key: "all", label: t("tabCloseAll"), icon: XSquare, onSelect: () => close(o.id, "all") },
    ];
  };

  const tabProps = (id: string) => ({
    ...dragProps(id),
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setMenu({ x: e.clientX, y: e.clientY, id });
    },
    onAuxClick: (e: MouseEvent) => {
      if (e.button === MIDDLE_BUTTON) close(id, "self");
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
      {menu && menuObject && <TabContextMenu x={menu.x} y={menu.y} items={menuItems(menuObject)} onClose={closeMenu} />}
      {pendingClose && <ConfirmDialog open title={t("workspaceUnsavedTitle")} subtitle={t("workspaceUnsavedDesc")}
        confirmLabel={t("tabDiscardBtn")} cancelLabel={t("cancelButton")}
        onCancel={() => setPendingClose(null)} onConfirm={() => { closeObjects(pendingClose); setPendingClose(null); }} />}
    </>
  );
}
