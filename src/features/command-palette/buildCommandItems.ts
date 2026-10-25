import { Settings, Plus, Moon, Terminal, GitFork, RefreshCw, Database, Unplug, ArrowLeftRight, LogOut, Bot, ZoomIn, ZoomOut, RotateCcw } from "lucide-react";
import type { TranslationKey } from "../../lib/i18n/mapping";
import type { ConnectionConfig, ConnectionMeta } from "../../shared/types";
import type { ThemePref } from "../../stores/themeStore";
import { useLayoutStore } from "../../stores/layoutStore";
import { changeAppZoom } from "../../hooks/useSettings";
import { ENGINE_META } from "../connection/engineMeta";
import { erObject, compareObject, consoleObject } from "../workspace/workspaceObjects";
import { requireContextConnection } from "./contextConnection";
import { connectSaved, disconnectActive, focusObject } from "./paletteActions";
import { connectionHostLabel } from "./connectionLabel";
import type { PaletteItem } from "./paletteTypes";

const NEXT_THEME: Record<ThemePref, ThemePref> = { light: "dark", dark: "system", system: "light" };
const THEME_KEY: Record<ThemePref, TranslationKey> = { light: "themeLight", dark: "themeDark", system: "themeSystem" };

export interface CommandDeps {
  t: (key: TranslationKey) => string;
  savedConnections: ConnectionConfig[];
  activeConnections: ConnectionMeta[];
  themePref: ThemePref;
  setThemePref: (p: ThemePref) => void;
  onNewConnection: () => void;
  onOpenSettings: () => void;
  onRequestExit?: () => void;
  refreshCatalog: () => void;
  notify: (message: string) => void;
}

export function buildCommandItems(d: CommandDeps): PaletteItem[] {
  const needConn = () => requireContextConnection(d.t("cmdNoActiveConnection"));
  return [
    {
      id: "cmd:toggle-agent",
      category: "commands",
      label: d.t("agentToolbarBtn"),
      description: d.t("agentToolbarTooltip"),
      icon: Bot,
      iconColor: "var(--icon-purple)",
      action: () => useLayoutStore.getState().toggleAgentPanel(),
    },
    { id: "cmd:new-console", category: "commands", label: d.t("lblNewConsole"), description: d.t("descNewConsole"), icon: Terminal, iconColor: "var(--icon-teal)",
      action: () => { const c = needConn(); focusObject(consoleObject(c, `${d.t("cmdConsoleLabel")}: ${c.name}`)); } },
    { id: "cmd:er-diagram", category: "commands", label: d.t("lblErDiagram"), description: d.t("descErDiagram"), icon: GitFork, iconColor: "var(--icon-purple)",
      action: () => {
        const c = needConn();
        const saved = d.savedConnections.find((s) => s.id === c.id);
        focusObject(erObject(c, `${d.t("cmdErLabel")}: ${c.name}`, undefined, c.db_type === "mysql" ? saved?.database : undefined));
      } },
    { id: "cmd:compare-sync", category: "commands", label: d.t("cmdCompareSync"), description: d.t("descCompareSync"), icon: ArrowLeftRight, iconColor: "var(--icon-blue)",
      action: () => { const c = needConn(); focusObject(compareObject(c, `${d.t("cmdCompareSync")}: ${c.name}`)); } },
    { id: "cmd:refresh-catalog", category: "commands", label: d.t("cmdRefreshCatalog"), description: d.t("descRefreshCatalog"), icon: RefreshCw, iconColor: "var(--icon-green)", action: d.refreshCatalog },
    { id: "cmd:new-connection", category: "commands", label: d.t("lblNewConnection"), description: d.t("descNewConnection"), icon: Plus, iconColor: "var(--icon-green)", action: d.onNewConnection },
    { id: "cmd:open-settings", category: "commands", label: d.t("lblOpenSettings"), description: d.t("descOpenSettings"), icon: Settings, iconColor: "var(--icon-teal)", action: d.onOpenSettings },
    { id: "cmd:toggle-theme", category: "commands", label: `${d.t("lblToggleTheme")} (${d.t("lblThemeCurrent")}: ${d.t(THEME_KEY[d.themePref])})`,
      description: d.t("descToggleTheme"), icon: Moon, iconColor: "var(--icon-purple)", action: () => d.setThemePref(NEXT_THEME[d.themePref]) },
    { id: "cmd:zoom-in", category: "commands", label: d.t("cmdZoomIn"), description: d.t("descZoomIn"), icon: ZoomIn, iconColor: "var(--icon-blue)", action: () => { changeAppZoom("in"); } },
    { id: "cmd:zoom-out", category: "commands", label: d.t("cmdZoomOut"), description: d.t("descZoomOut"), icon: ZoomOut, iconColor: "var(--icon-blue)", action: () => { changeAppZoom("out"); } },
    { id: "cmd:zoom-reset", category: "commands", label: d.t("cmdZoomReset"), description: d.t("descZoomReset"), icon: RotateCcw, iconColor: "var(--icon-amber)", action: () => { changeAppZoom("reset"); } },
    ...(d.onRequestExit
      ? [
          {
            id: "cmd:quit-app",
            category: "commands" as const,
            label: d.t("cmdQuitApp"),
            description: d.t("cmdQuitAppDesc"),
            icon: LogOut,
            iconColor: "var(--icon-red)",
            action: d.onRequestExit,
          },
        ]
      : []),
  ];
}

export function buildConnectionItems(d: CommandDeps): PaletteItem[] {
  return d.savedConnections.flatMap((conn): PaletteItem[] => {
    const description = `${ENGINE_META[conn.db_type].label} · ${connectionHostLabel(conn)}`;
    const active = d.activeConnections.find((c) => c.id === conn.id);
    if (!active) {
      return [{ id: `conn:connect:${conn.id}`, category: "connections", label: `${d.t("lblConnectTo")} ${conn.name}`, description, icon: Database, iconColor: "var(--icon-blue)",
        action: async () => { const meta = await connectSaved(conn); d.notify(`${d.t("cmdConnectedTo")} ${meta.name}`); } }];
    }
    return [
      { id: `conn:console:${conn.id}`, category: "connections", label: `${d.t("cmdOpenConsoleFor")} ${conn.name}`, description, icon: Terminal, iconColor: "var(--icon-teal)",
        action: () => focusObject(consoleObject(active, `${d.t("cmdConsoleLabel")}: ${conn.name}`)) },
      { id: `conn:disconnect:${conn.id}`, category: "connections", label: `${d.t("cmdDisconnectFrom")} ${conn.name}`, description, icon: Unplug, iconColor: "var(--icon-red)",
        action: () => disconnectActive(conn.id) },
    ];
  });
}
