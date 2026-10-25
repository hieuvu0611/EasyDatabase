import { useEffect, useMemo } from "react";
import { useConnectionStore } from "../connection/connectionStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useViewStore } from "../../stores/viewStore";
import { useThemeStore } from "../../stores/themeStore";
import { useSavedQueries } from "../../hooks/useSavedQueries";
import { useTranslation } from "../../hooks/useTranslation";
import { useToast } from "../../shared/ui/Toast";
import { useCatalogStore, type CatalogSnapshot } from "./catalogStore";
import { buildCommandItems, buildConnectionItems } from "./buildCommandItems";
import { buildTabItems, buildTableItems, buildColumnItems, buildSnippetItems, buildHistoryItems, type CatalogSource } from "./buildDataItems";
import type { PaletteItem } from "./paletteTypes";
import type { ConnectionMeta } from "../../shared/types";

export interface CatalogStatus { conn: ConnectionMeta; snapshot: CatalogSnapshot | undefined }

export function usePaletteItems(
  onNewConnection: () => void,
  onOpenSettings: () => void,
  onRequestExit?: () => void
): { items: PaletteItem[]; catalog: CatalogStatus[] } {
  const { t } = useTranslation();
  const { toast } = useToast();
  const savedConnections = useConnectionStore((s) => s.savedConnections);
  const activeConnections = useConnectionStore((s) => s.activeConnections);
  const openObjects = useWorkspaceStore((s) => s.openObjects);
  const queryHistory = useViewStore((s) => s.queryHistory);
  const themePref = useThemeStore((s) => s.pref);
  const setThemePref = useThemeStore((s) => s.setPref);
  const { load: loadSaved, queries: savedQueries } = useSavedQueries();
  const snapshots = useCatalogStore((s) => s.snapshots);
  const ensure = useCatalogStore((s) => s.ensure);

  useEffect(() => { loadSaved(); }, [loadSaved]);
  useEffect(() => { activeConnections.forEach((c) => { void ensure(c.id); }); }, [activeConnections, ensure]);

  const catalog = useMemo(() => activeConnections.map((conn) => ({ conn, snapshot: snapshots[conn.id] })), [activeConnections, snapshots]);

  const items = useMemo(() => {
    const sources: CatalogSource[] = catalog.map(({ conn, snapshot }) => ({ conn, entries: snapshot?.entries ?? [] }));
    const deps = {
      t, savedConnections, activeConnections, themePref, setThemePref, onNewConnection, onOpenSettings, onRequestExit,
      refreshCatalog: () => activeConnections.forEach((c) => { void ensure(c.id, true); }),
      notify: (message: string) => toast(message, "success"),
    };
    return [
      ...buildCommandItems(deps),
      ...buildConnectionItems(deps),
      ...buildTabItems(openObjects, activeConnections),
      ...buildTableItems(t, sources),
      ...buildColumnItems(sources),
      ...buildSnippetItems(t, savedQueries),
      ...buildHistoryItems(t, queryHistory, savedConnections, activeConnections),
    ];
  }, [t, toast, savedConnections, activeConnections, themePref, setThemePref, onNewConnection, onOpenSettings, onRequestExit, ensure, catalog, openObjects, savedQueries, queryHistory]);

  return { items, catalog };
}
