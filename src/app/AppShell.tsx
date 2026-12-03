import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Toolbar } from "./Toolbar";
import { StatusBar } from "./StatusBar";
import { ResizableSplit } from "../shared/ui/ResizableSplit";
import { ExplorerTree } from "../features/explorer/ExplorerTree";
import { Workspace } from "../features/workspace/Workspace";
import { ErDiagramWorkspace } from "../features/er-diagram/ErDiagramWorkspace";
import { ConnectionDialogShell } from "../features/connection/ConnectionDialogShell";
import { SettingsShell, type SettingsTabId } from "../features/settings/SettingsShell";
import { CommandPalette } from "../features/command-palette/CommandPalette";
import { usePaletteHotkey, usePaletteStore } from "../features/command-palette/useCommandPalette";
import { useLayoutStore } from "../stores/layoutStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { useConnectionStore } from "../features/connection/connectionStore";
import { useTheme } from "../shared/ui/useTheme";
import { BackupProgressWidget } from "../features/explorer/BackupProgressWidget";
import { useSettings, handleAppZoomKeyDown } from "../hooks/useSettings";
import { useSettingsStore } from "../stores/settingsStore";
import { applyFontSettings } from "../shared/ui/applyFontSettings";
import { useAppCloseGuard } from "../features/app-lifecycle/useAppCloseGuard";
import { ConfirmCloseModal } from "../features/app-lifecycle/ConfirmCloseModal";
import { AgentChatPanel } from "../features/agent/AgentChatPanel";
import { McpApprovalDialog } from "../features/mcp-approval/McpApprovalDialog";
import { UpdateBanner } from "../features/updater/UpdateBanner";
import { UpdateModal } from "../features/updater/UpdateModal";
import { useAppUpdater } from "../features/updater/useAppUpdater";
import type { ConnectionConfig } from "../shared/types";

const SHELL_STYLE = { background: "var(--canvas)", color: "var(--text-primary)" } as const;

export function AppShell() {
  useTheme();
  const { loadSettings } = useSettings();
  const settings = useSettingsStore((s) => s.settings);

  useEffect(() => {
    loadSettings();
    // Load once on mount: `loadSettings` is a new function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    applyFontSettings(settings);
    // applyFontSettings reads exactly these fields; other settings must not re-apply fonts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    settings.system_font_size,
    settings.table_font_size,
    settings.editor_font_size,
    settings.desc_font_size,
    settings.ui_zoom,
    settings.system_font_family,
    settings.editor_font_family,
  ]);

  useEffect(() => {
    const onZoomKeyDown = (e: KeyboardEvent) => {
      handleAppZoomKeyDown(e);
    };
    window.addEventListener("keydown", onZoomKeyDown);
    return () => window.removeEventListener("keydown", onZoomKeyDown);
  }, []);

  const setPaletteOpen = usePaletteStore((s) => s.setOpen);
  const openPalette = useCallback(() => {
    if (
      typeof document !== "undefined" &&
      document.querySelector('[aria-modal="true"]:not([data-testid="settings-page"])') !== null
    ) {
      return;
    }
    setPaletteOpen(true);
  }, [setPaletteOpen]);
  const {
    explorerWidth,
    setExplorerWidth,
    explorerCollapsed,
    setExplorerCollapsed,
    toggleExplorer,
    agentPanelOpen,
    toggleAgentPanel,
  } = useLayoutStore();
  const activeObjectId = useWorkspaceStore((s) => s.activeObjectId);
  const active = useWorkspaceStore((s) => s.openObjects.find((o) => o.id === s.activeObjectId));
  const [isCompactViewport, setIsCompactViewport] = useState(
    () => typeof window !== "undefined" && window.innerWidth > 0 && window.innerWidth < 768
  );
  const [mobileExplorerOpen, setMobileExplorerOpen] = useState(false);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth > 0) {
        setIsCompactViewport(window.innerWidth < 768);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const prevAgentOpenRef = useRef(agentPanelOpen);
  useEffect(() => {
    if (!prevAgentOpenRef.current && agentPanelOpen && typeof window !== "undefined" && window.innerWidth > 0 && window.innerWidth <= 900) {
      setExplorerCollapsed(true);
      setMobileExplorerOpen(false);
    }
    prevAgentOpenRef.current = agentPanelOpen;
  }, [agentPanelOpen, setExplorerCollapsed]);

  useEffect(() => {
    if (activeObjectId && isCompactViewport) {
      setMobileExplorerOpen(false);
    }
  }, [activeObjectId, isCompactViewport]);
  const rowCount = useWorkspaceStore((s) => active ? (s.rowCounts.get(active.id) ?? undefined) : undefined);
  const activeConnections = useConnectionStore((s) => s.activeConnections);
  const savedConnections = useConnectionStore((s) => s.savedConnections);
  const activeConn = active ? activeConnections.find((c) => c.id === active.connId) : null;
  const savedConn = active ? savedConnections.find((c) => c.id === active.connId) : null;
  const connectionName = activeConn?.name || savedConn?.name;
  const activeDb = active?.database || savedConn?.database;
  const statusObjectLabel = active
    ? activeDb && !active.label.includes(activeDb)
      ? `${activeDb} › ${active.label}`
      : active.label
    : undefined;
  const [dialog, setDialog] = useState<{ open: boolean; initial?: ConnectionConfig }>({ open: false });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>("general");
  const { showConfirm, requestClose, cancelClose } = useAppCloseGuard();

  const openNewConnection = useCallback(() => {
    setSettingsOpen(false);
    setPaletteOpen(false);
    setDialog({ open: true });
  }, [setPaletteOpen]);
  const openSettingsAt = useCallback((tab: SettingsTabId) => {
    setDialog({ open: false });
    setPaletteOpen(false);
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  }, [setPaletteOpen]);
  const openEditConnection = useCallback((config: ConnectionConfig) => {
    setSettingsOpen(false);
    setPaletteOpen(false);
    setDialog({ open: true, initial: config });
  }, [setPaletteOpen]);
  const openGeneralSettings = useCallback(() => openSettingsAt("general"), [openSettingsAt]);

  const erPopoutParams = useMemo(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get("er_popout") !== "1") return null;
    const connId = params.get("connId") || "";
    const dbType = (params.get("dbType") || "postgres") as
      | "postgres"
      | "mysql"
      | "mongodb"
      | "redis";
    const database = params.get("database") || undefined;
    if (!connId) return null;
    return { connId, dbType, database };
  }, []);

  const isAgentPopout = useMemo(() => {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    return params.get("agent_popout") === "1";
  }, []);

  useAppUpdater(!erPopoutParams && !isAgentPopout);

  usePaletteHotkey(!erPopoutParams && !isAgentPopout && !dialog.open && !settingsOpen && !showConfirm);

  useEffect(() => {
    if (erPopoutParams || isAgentPopout) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        toggleAgentPanel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [erPopoutParams, isAgentPopout, toggleAgentPanel]);

  if (erPopoutParams) {
    return (
      <div className="flex flex-col h-screen w-screen select-none overflow-hidden" style={SHELL_STYLE}>
        <ErDiagramWorkspace
          connId={erPopoutParams.connId}
          dbType={erPopoutParams.dbType}
          database={erPopoutParams.database}
          isPopoutWindow={true}
        />
      </div>
    );
  }

  if (isAgentPopout) {
    return (
      <div className="flex flex-col h-screen w-screen select-none overflow-hidden" style={SHELL_STYLE}>
        <AgentChatPanel
          onOpenSettings={(tab) => openSettingsAt(tab ?? "ai")}
          isPopoutWindow={true}
        />
        {settingsOpen && (
          <SettingsShell
            initialTab={settingsInitialTab}
            onClose={() => setSettingsOpen(false)}
          />
        )}
      </div>
    );
  }

  const explorerOpen = isCompactViewport ? mobileExplorerOpen : !explorerCollapsed;
  const handleToggleExplorer = () => {
    if (isCompactViewport) {
      setMobileExplorerOpen((v) => !v);
    } else {
      toggleExplorer();
    }
  };

  return (
    <div className="flex flex-col h-screen select-none overflow-hidden" style={SHELL_STYLE}>
      <McpApprovalDialog />
      <Toolbar
        onNewConnection={openNewConnection}
        onOpenSettings={openGeneralSettings}
        onOpenPalette={openPalette}
        explorerOpen={explorerOpen}
        onToggleExplorer={handleToggleExplorer}
      />
      <UpdateBanner />
      <div className="flex-1 flex overflow-hidden min-h-0 relative">
        {isCompactViewport ? (
          <>
            <div className="flex-1 flex flex-col overflow-hidden min-w-0 bg-bg">
              <Workspace />
            </div>
            {mobileExplorerOpen && (
              <div
                className="ed-mobile-explorer-backdrop"
                onClick={() => setMobileExplorerOpen(false)}
              >
                <div
                  className="ed-mobile-explorer-drawer"
                  onClick={(e) => e.stopPropagation()}
                >
                  <ExplorerTree
                    onEdit={openEditConnection}
                    onNewConnection={openNewConnection}
                    onOpenPalette={openPalette}
                  />
                </div>
              </div>
            )}
          </>
        ) : explorerCollapsed ? (
          <div className="flex-1 flex flex-col overflow-hidden min-w-0 bg-bg">
            <Workspace />
          </div>
        ) : (
          <ResizableSplit
            leftWidth={explorerWidth}
            onLeftWidthChange={setExplorerWidth}
            left={
              <ExplorerTree
                onEdit={openEditConnection}
                onNewConnection={openNewConnection}
                onOpenPalette={openPalette}
              />
            }
            right={<Workspace />}
          />
        )}
        {agentPanelOpen && (
          <AgentChatPanel onOpenSettings={(tab) => openSettingsAt(tab ?? "ai")} />
        )}
      </div>
      <StatusBar engine={active?.engine} connection={connectionName} connected={Boolean(activeConn)} env={savedConn?.advanced?.environment_tag} object={statusObjectLabel} rowCount={rowCount} />
      {dialog.open && (
        <ConnectionDialogShell
          key={dialog.initial?.id ?? "new"}
          initial={dialog.initial}
          onClose={() => setDialog({ open: false })}
        />
      )}
      {settingsOpen && (
        <SettingsShell
          initialTab={settingsInitialTab}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      <CommandPalette
        onNewConnection={openNewConnection}
        onOpenSettings={openGeneralSettings}
        onRequestExit={requestClose}
      />
      <BackupProgressWidget />
      <UpdateModal />
      {showConfirm && <ConfirmCloseModal onClose={cancelClose} />}
    </div>
  );
}
