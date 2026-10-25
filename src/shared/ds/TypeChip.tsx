import type { ReactNode } from "react";
import { Badge } from "./Badge";

export interface TypeChipProps {
  children: ReactNode;
  title?: string;
  size?: "sm" | "xs";
}

export function TypeChip({ children, title, size = "xs" }: TypeChipProps) {
  return (
    <Badge tone="accent" size={size} mono title={title}>
      {children}
    </Badge>
  );
}
