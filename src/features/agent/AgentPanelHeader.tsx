import { useTranslation } from "../../hooks/useTranslation";
import { Icon, IconButton, MenuButton, type MenuEntry } from "../../shared/ds";

interface AgentPanelHeaderProps {
  onNewChat: () => void;
  onHistory: () => void;
  menuItems: MenuEntry[];
  /** Omitted in the pop-out window (nothing to close). */
  onClose?: () => void;
}

/** Title + New chat + History; everything else lives in the ⋯ menu. Model/mode live in the composer. */
export function AgentPanelHeader({ onNewChat, onHistory, menuItems, onClose }: AgentPanelHeaderProps) {
  const { t } = useTranslation();
  return (
    <div className="ed-panelhead ed-agent-header">
      <div className="ed-panelhead-title" title={t("agentPanelTitle")}>
        <span>{t("agentPanelTitle")}</span>
      </div>
      <div className="ed-panelhead-actions">
        <IconButton
          icon="plus" label={t("agentNewChatTooltip")}
          data-testid="agent-new-chat-btn" onClick={onNewChat}
        />
        <IconButton
          icon="history" label={t("agentHistoryBtn")}
          data-testid="agent-history-btn" onClick={onHistory}
        />
        <MenuButton icon="more-h" label={t("agentMoreActions")} items={menuItems} />
        {onClose && (
          <IconButton icon={<Icon name="x" size={18} />} label={t("agentClosePanelTooltip")} data-testid="agent-close-btn" onClick={onClose} />
        )}
      </div>
    </div>
  );
}
