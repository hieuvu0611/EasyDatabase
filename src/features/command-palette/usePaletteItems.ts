import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useViewStore } from "../../stores/viewStore";
import { useThemeStore } from "../../stores/themeStore";
import { useSavedQueries } from "../../hooks/useSavedQueries";
import { useTranslation } from "../../hooks/useTranslation";
import { useToast } from "../../shared/ui/Toast";
import { useCatalogStore, type CatalogSnapshot } from "./catalogStore";
import { buildCommandItems, buildConnectionItems } from "./buildCommandItems";
import { buildTabItems, getCatalogItems, buildSnippetItems, buildHistoryItems } from "./buildDataItems";
import type { PaletteItem } from "./paletteTypes";
import type { ConnectionMeta } from "../../shared/types";

export interface CatalogStatus { conn: ConnectionMeta; snapshot: CatalogSnapshot | undefined }

export function usePaletteItems(
  onNewConnection: () => void,
  onOpenSettings: () => void,
  onRequestExit?: () => void
): { items: PaletteItem[]; catalog: CatalogStatus[] } {
  const { t, language } = useTranslation();
  const { toast } = useToast();
  const savedConnections = useConnectionStore((s) => s.savedConnections);
  const activeConnections = useConnectionStore((s) => s.activeConnections);
  const openObjects = useWorkspaceStore((s) => s.openObjects);
  const queryHistory = useViewStore((s) => s.queryHistory);
  const themePref = useThemeStore((s) => s.pref);
  const setThemePref = useThemeStore((s) => s.setPref);
  const { load: loadSaved, queries: savedQueries } = useSavedQueries();
  const snapshots = useCatalogStore((s) => s.snapshots);
  const entriesByConnection = useCatalogStore(useShallow((s) => activeConnections.map((conn) => s.snapshots[conn.id]?.entries)));
  const ensure = useCatalogStore((s) => s.ensure);

  useEffect(() => { loadSaved(); }, [loadSaved]);
  useEffect(() => { activeConnections.forEach((c) => { void ensure(c.id); }); }, [activeConnections, ensure]);

  const catalog = useMemo(() => activeConnections.map((conn) => ({ conn, snapshot: snapshots[conn.id] })), [activeConnections, snapshots]);

  const databaseItems = useMemo(() => {
    const sections = activeConnections.flatMap((conn, index) => {
      const entries = entriesByConnection[index];
      return entries ? [getCatalogItems(t, language, conn, entries)] : [];
    });
    return [...sections.flatMap((section) => section.tables), ...sections.flatMap((section) => section.columns)];
  }, [t, language, activeConnections, entriesByConnection]);

  const commandItems = useMemo(() => {
    const deps = {
      t, savedConnections, activeConnections, themePref, setThemePref, onNewConnection, onOpenSettings, onRequestExit,
      refreshCatalog: () => activeConnections.forEach((c) => { void ensure(c.id, true); }),
      notify: (message: string) => toast(message, "success"),
    };
    return [...buildCommandItems(deps), ...buildConnectionItems(deps)];
  }, [t, toast, savedConnections, activeConnections, themePref, setThemePref, onNewConnection, onOpenSettings, onRequestExit, ensure]);

  const tabs = useMemo(() => buildTabItems(openObjects, activeConnections), [openObjects, activeConnections]);
  const snippets = useMemo(() => buildSnippetItems(t, savedQueries), [t, savedQueries]);
  const history = useMemo(() => buildHistoryItems(t, queryHistory, savedConnections, activeConnections), [t, queryHistory, savedConnections, activeConnections]);
  const items = useMemo(() => [...commandItems, ...tabs, ...databaseItems, ...snippets, ...history], [commandItems, tabs, databaseItems, snippets, history]);

  return { items, catalog };
}
