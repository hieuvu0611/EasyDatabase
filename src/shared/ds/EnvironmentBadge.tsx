import { useTranslation } from "../../hooks/useTranslation";
import { Badge } from "./Badge";
import type { Env, Tone } from "./types";

const ENV_TONE: Record<Env, Tone> = {
  development: "success",
  staging: "warning",
  production: "destructive",
};

export interface EnvironmentBadgeProps {
  env: Env;
  label?: string;
  size?: "sm" | "xs";
}

export function EnvironmentBadge({ env, label, size = "xs" }: EnvironmentBadgeProps) {
  const { t } = useTranslation();
  const key = env in ENV_TONE ? env : "development";
  const isProd = key === "production";
  const defaultLabel =
    key === "production" ? t("dsEnvProduction") : key === "staging" ? t("dsEnvStaging") : t("dsEnvDevelopment");
  return (
    <Badge
      tone={ENV_TONE[key]}
      variant={isProd ? "solid" : "soft"}
      size={size}
      upper
      dot={!isProd}
      icon={isProd ? "alert" : null}
      title={env}
    >
      {label || defaultLabel}
    </Badge>
  );
}
