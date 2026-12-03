import { Button, Icon, StatusBar as DsStatusBar, Tooltip, type Engine, type Env } from "../shared/ds";
import { useTranslation } from "../hooks/useTranslation";
import { changeAppZoom } from "../hooks/useSettings";
import { useSettingsStore } from "../stores/settingsStore";
import { useUpdaterStore } from "../features/updater/updaterStore";
import { uiZoomPercent } from "../shared/ui/applyFontSettings";
import type { DbType } from "../shared/types";

interface StatusBarProps {
  engine?: string;
  connection?: string;
  /** True only while the connection is live (not merely saved). */
  connected?: boolean;
  env?: Env;
  object?: string;
  rowCount?: number;
}

const ENGINE_BY_DB_TYPE: Record<DbType, Engine> = {
  postgres: "postgres",
  mysql: "mysql",
  mongodb: "mongo",
  redis: "redis",
};

export function StatusBar({ engine, connection, connected = false, env, object, rowCount }: StatusBarProps) {
  const { t } = useTranslation();
  const uiZoom = useSettingsStore((s) => uiZoomPercent(s.settings.ui_zoom));
  const updaterStatus = useUpdaterStore((s) => s.status);
  const availableUpdate = useUpdaterStore((s) => s.available);
  const updateProgress = useUpdaterStore((s) => s.progress);
  const dismissedVersion = useUpdaterStore((s) => s.dismissedVersion);
  const openUpdateModal = useUpdaterStore((s) => s.openModal);

  const showUpdatePill =
    availableUpdate &&
    dismissedVersion !== availableUpdate.version &&
    (updaterStatus === "available" ||
      updaterStatus === "downloading" ||
      updaterStatus === "ready");

  const updatePillLabel =
    updaterStatus === "downloading"
      ? t("updateStatusDownloading")
          .replace("{version}", availableUpdate?.version ?? "")
          .replace("{percent}", String(updateProgress?.percent ?? 0))
      : updaterStatus === "ready"
        ? t("updateStatusReady").replace("{version}", availableUpdate?.version ?? "")
        : t("updateStatusAvailable").replace("{version}", availableUpdate?.version ?? "");

  return (
    <DsStatusBar
      connection={connection ?? t("shellNotConnected")}
      connected={Boolean(connection) && connected}
      env={connection ? env : undefined}
      engine={engine ? ENGINE_BY_DB_TYPE[engine as DbType] : undefined}
      path={object}
      rows={rowCount}
    >
      {showUpdatePill ? (
        <Button
          size="sm"
          variant="borderless"
          onClick={openUpdateModal}
          style={{
            minHeight: 20,
            height: 20,
            padding: "0 6px",
            fontSize: "var(--desc-font-size, 11px)",
            color: "var(--accent-text)",
          }}
        >
          <Icon name="download" size={14} />
          <span>{updatePillLabel}</span>
        </Button>
      ) : null}
      {uiZoom !== 100 ? (
        <Tooltip label={t("uiZoomStatusTooltip")}>
          <Button
            size="sm"
            variant="borderless"
            onClick={() => changeAppZoom("reset")}
            style={{
              minHeight: 20,
              height: 20,
              padding: "0 6px",
              fontSize: "var(--desc-font-size, 11px)",
              color: "var(--text-secondary)",
            }}
          >
            {uiZoom}%
          </Button>
        </Tooltip>
      ) : null}
    </DsStatusBar>
  );
}
