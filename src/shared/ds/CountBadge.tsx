import { Badge } from "./Badge";
import type { ToneInput } from "./primitiveUtils";

const DEFAULT_MAX = 999;

export interface CountBadgeProps {
  count: number;
  max?: number;
  tone?: ToneInput;
  variant?: "soft" | "solid";
}

export function CountBadge({ count, max = DEFAULT_MAX, tone = "neutral", variant = "soft" }: CountBadgeProps) {
  return (
    <Badge tone={tone} variant={variant} size="xs" className="ed-badge-count">
      {count > max ? `${max}+` : count}
    </Badge>
  );
}
