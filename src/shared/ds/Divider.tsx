import { cx } from "./cx";

export interface DividerProps {
  vertical?: boolean;
  className?: string;
}

export function Divider({ vertical, className }: DividerProps) {
  return (
    <hr
      className={cx("ed-divider", vertical ? "ed-divider-v" : "ed-divider-h", className)}
      aria-orientation={vertical ? "vertical" : undefined}
    />
  );
}
