import type { ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { EngineBadge } from "./EngineBadge";
import { EnvironmentBadge } from "./EnvironmentBadge";
import type { Engine, Env } from "./types";

export interface StatusBarProps {
  connection?: string;
  /** Live state of `connection`; the green dot shows only while connected. */
  connected?: boolean;
  env?: Env;
  engine?: Engine;
  path?: string;
  rows?: number;
  children?: ReactNode;
}

export function StatusBar({ connection, connected = true, env, engine, path, rows, children }: StatusBarProps) {
  const { t } = useTranslation();
  return (
    <footer className="ed-statusbar" role="status">
      {connection ? (
        <span className="ed-statusbar-item">
          {connected ? <span className="ed-dot" style={{ background: "var(--success)", width: 6, height: 6 }} /> : null}
          {connection}
        </span>
      ) : null}
      {env ? <EnvironmentBadge env={env} /> : null}
      {engine ? <EngineBadge engine={engine} /> : null}
      {path ? <span className="ed-statusbar-item ed-statusbar-path">{path}</span> : null}
      <span className="ed-statusbar-spacer" />
      {children}
      {rows != null ? <span className="ed-statusbar-item">{`${rows.toLocaleString()} ${t("dsDataRowsUnit")}`}</span> : null}
    </footer>
  );
}
