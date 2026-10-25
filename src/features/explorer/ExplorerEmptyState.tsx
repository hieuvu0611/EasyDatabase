import { Button, EmptyState, Kbd } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface Props {
  hasActiveConnection: boolean;
  onNewConnection?: () => void;
  onOpenConsole: () => void;
  onOpenPalette?: () => void;
}

/** First-run state of the explorer: three ways to get going. */
export function ExplorerEmptyState({ hasActiveConnection, onNewConnection, onOpenConsole, onOpenPalette }: Props) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon="database"
      title={t("exEmptyTitle")}
      description={t("exEmptyDesc")}
      actions={
        <div className="flex flex-col gap-2 w-full">
          <Button variant="primary" icon="plus" onClick={onNewConnection}>{t("exNewConnection")}</Button>
          <Button
            icon="terminal"
            onClick={onOpenConsole}
            disabled={!hasActiveConnection}
            disabledReason={hasActiveConnection ? undefined : t("exOpenConsoleReason")}
          >
            {t("exOpenConsole")}
          </Button>
          <Button icon="search" iconEnd={<Kbd>⌘K</Kbd>} onClick={onOpenPalette}>{t("exOpenPalette")}</Button>
        </div>
      }
    />
  );
}
