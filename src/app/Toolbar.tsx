import { Button, IconButton, Kbd, Toolbar as DsToolbar } from "../shared/ds";
import { useThemeStore } from "../stores/themeStore";
import { useLayoutStore } from "../stores/layoutStore";
import { useTranslation } from "../hooks/useTranslation";

interface ToolbarProps {
  onNewConnection?: () => void;
  onOpenSettings?: () => void;
  onOpenPalette?: () => void;
  explorerOpen?: boolean;
  onToggleExplorer?: () => void;
}

const THEME_ICON = { light: "sun", dark: "moon", system: "monitor" } as const;
const THEME_LABEL_KEY = { light: "themeLight", dark: "themeDark", system: "themeSystem" } as const;
const NEXT_THEME = { light: "dark", dark: "system", system: "light" } as const;

export function Toolbar({
  onNewConnection,
  onOpenSettings,
  onOpenPalette,
  explorerOpen = true,
  onToggleExplorer,
}: ToolbarProps) {
  const { pref, setPref } = useThemeStore();
  const { agentPanelOpen, toggleAgentPanel } = useLayoutStore();
  const { t } = useTranslation();

  return (
    <DsToolbar label={t("shellToolbarLabel")} style={{ flexShrink: 0 }}>
      <DsToolbar.Group>
        {onToggleExplorer ? (
          <IconButton
            icon="panel-left"
            label={t("shellToggleExplorer")}
            pressed={explorerOpen}
            onClick={onToggleExplorer}
          />
        ) : null}
        <img src="/easydatabase-logo.svg" alt="" width={20} height={20} className="shrink-0" />
        <span className="ed-t-headline ed-toolbar-brand-text">EasyDatabase</span>
      </DsToolbar.Group>
      <DsToolbar.Grow>
        <Button icon="search" iconEnd={<Kbd>⌘K</Kbd>} onClick={onOpenPalette} className="ed-btn-search">
          {t("searchButton")}
        </Button>
      </DsToolbar.Grow>
      <DsToolbar.Group>
        <Button
          data-testid="toolbar-agent-toggle"
          icon="bot"
          variant={agentPanelOpen ? "secondary" : "borderless"}
          aria-pressed={agentPanelOpen}
          aria-label={t("agentToolbarTooltip")}
          onClick={toggleAgentPanel}
        >
          <span className="ed-toolbar-btn-label">{t("agentToolbarBtn")}</span>
        </Button>
        <IconButton
          icon={THEME_ICON[pref]}
          label={`${t("themeTooltip")}: ${t(THEME_LABEL_KEY[pref])}`}
          onClick={() => setPref(NEXT_THEME[pref])}
        />
        <Button
          variant="primary"
          icon="plus"
          aria-label={t("newConnection")}
          onClick={onNewConnection}
        >
          <span className="ed-toolbar-btn-label">{t("newConnection")}</span>
        </Button>
        <IconButton icon="settings" label={t("settingsTooltip")} onClick={onOpenSettings} />
      </DsToolbar.Group>
    </DsToolbar>
  );
}
