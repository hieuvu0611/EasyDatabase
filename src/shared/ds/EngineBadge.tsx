import { BrandIcon, type BrandIconName } from "./BrandIcon";
import type { Engine } from "./types";

/** Brand names are not translated. */
const ENGINES: Record<Engine, { name: string; icon: BrandIconName }> = {
  postgres: { name: "PostgreSQL", icon: "engine-postgres" },
  mysql: { name: "MySQL", icon: "engine-mysql" },
  mongo: { name: "MongoDB", icon: "engine-mongo" },
  redis: { name: "Redis", icon: "engine-redis" },
};

export interface EngineBadgeProps {
  engine: Engine;
  label?: string;
  hideLabel?: boolean;
}

export function EngineBadge({ engine, label, hideLabel }: EngineBadgeProps) {
  const e = ENGINES[engine] ?? ENGINES.postgres;
  return (
    <span className="ed-engine" title={e.name}>
      <BrandIcon name={e.icon} />
      {hideLabel ? <span className="ed-sr">{e.name}</span> : label || e.name}
    </span>
  );
}
