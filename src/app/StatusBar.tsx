import { StatusBar as DsStatusBar, type Engine, type Env } from "../shared/ds";
import { useTranslation } from "../hooks/useTranslation";
import { changeAppZoom } from "../hooks/useSettings";
import { useSettingsStore } from "../stores/settingsStore";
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

  return (
    <DsStatusBar
      connection={connection ?? t("shellNotConnected")}
      connected={Boolean(connection) && connected}
      env={connection ? env : undefined}
      engine={engine ? ENGINE_BY_DB_TYPE[engine as DbType] : undefined}
      path={object}
      rows={rowCount}
    >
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
