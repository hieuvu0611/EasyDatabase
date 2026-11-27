import { Icon, StatusBar as DsStatusBar, type Engine, type Env } from "../shared/ds";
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
        <button
          type="button"
          onClick={openUpdateModal}
          className="ed-statusbar-item cursor-pointer hover:opacity-80"
          style={{
            background: "transparent",
            border: 0,
            padding: 0,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            color: "var(--accent)",
          }}
        >
          <Icon name="download" size={16} />
          <span>{updatePillLabel}</span>
        </button>
      ) : null}
      {uiZoom !== 100 ? (
        <button
          type="button"
          onClick={() => changeAppZoom("reset")}
          title={t("uiZoomStatusTooltip")}
          className="ed-statusbar-item cursor-pointer hover:opacity-80"
          style={{ background: "transparent", border: 0, padding: 0 }}
        >
          {uiZoom}%
        </button>
      ) : null}
    </DsStatusBar>
  );
}
