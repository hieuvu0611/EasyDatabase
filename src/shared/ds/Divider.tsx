import { cx } from "./cx";

export interface DividerProps {
  vertical?: boolean;
}

export function Divider({ vertical }: DividerProps) {
  return (
    <hr
      className={cx("ed-divider", vertical ? "ed-divider-v" : "ed-divider-h")}
      aria-orientation={vertical ? "vertical" : undefined}
    />
  );
}
