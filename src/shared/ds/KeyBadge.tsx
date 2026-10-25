import type { ReactNode } from "react";
import { Badge } from "./Badge";
import type { Tone } from "./types";

const KEY_TONE: Record<string, Tone> = {
  PK: "warning",
  FK: "accent",
  UNIQUE: "neutral",
  INDEX: "neutral",
  "NOT NULL": "success",
};

export interface KeyBadgeProps {
  kind: "PK" | "FK" | "UNIQUE" | "INDEX" | "NOT NULL";
  title?: string;
  size?: "sm" | "xs";
  children?: ReactNode;
}

export function KeyBadge({ kind = "PK", title, size = "xs", children }: KeyBadgeProps) {
  return (
    <Badge tone={KEY_TONE[kind] ?? "neutral"} size={size} mono upper title={title}>
      {children || kind}
    </Badge>
  );
}
