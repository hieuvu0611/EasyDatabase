import type { ReactNode } from "react";
import { EngineBadge, EnvironmentBadge, type Engine, type Env } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { useConnectionStore } from "../connection/connectionStore";

interface Props {
  connId: string;
  engine: string;
  /** Database / schema / namespace the operation targets. */
  namespace?: string;
}

const ENV_VALUES: Env[] = ["development", "staging", "production"];

function toEngine(raw: string): Engine {
  if (raw === "mongodb" || raw === "mongo") return "mongo";
  if (raw === "mysql" || raw === "redis") return raw;
  return "postgres";
}

/** Read-only summary at the top of Backup / Restore: engine, connection, target, environment. */
export function OperationContext({ connId, engine, namespace }: Props) {
  const { t } = useTranslation();
  const config = useConnectionStore((s) => s.savedConnections.find((c) => c.id === connId));
  const rawEnv = String(config?.advanced?.environment_tag ?? "");
  const env = ENV_VALUES.find((e) => e === rawEnv);
  const rows: Array<[string, ReactNode]> = [
    [t("dbTypeLabel"), <EngineBadge key="e" engine={toEngine(engine)} />],
    [t("operationConnection"), config?.name ?? connId],
    ...(namespace ? [[t("operationTarget"), <span key="n" className="font-mono">{namespace}</span>] as [string, ReactNode]] : []),
    ...(env ? [[t("operationEnvironment"), <EnvironmentBadge key="v" env={env} />] as [string, ReactNode]] : []),
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 rounded-[var(--radius-surface-compact)] bg-[var(--surface-secondary)] px-3 py-2 ed-t-body m-0">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-[var(--text-secondary)]">{k}</dt>
          <dd className="m-0 min-w-0 truncate">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
