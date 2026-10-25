import { cx } from "./cx";
import { renderIcon } from "./Icon";
import { resolveTone, type ToneInput } from "./primitiveUtils";
import type { IconRef } from "./types";

const TILE_ICON_SIZE = { sm: 14, md: 16, lg: 20 } as const;

export interface IconTileProps {
  icon: IconRef;
  tone?: ToneInput;
  size?: "sm" | "md" | "lg";
}

export function IconTile({ icon, tone = "accent", size = "md" }: IconTileProps) {
  return (
    <span className={cx("ed-tile", `ed-tile-${size}`, `ed-tile-${resolveTone(tone)}`)}>
      {renderIcon(icon, TILE_ICON_SIZE[size])}
    </span>
  );
}
