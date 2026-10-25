import type { InputHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export interface RadioProps extends InputHTMLAttributes<HTMLInputElement> {
  label: ReactNode;
  description?: ReactNode;
}

export function Radio({ label, description, className, ...rest }: RadioProps) {
  return (
    <label className={cx("ed-check", rest.disabled && "is-disabled", className)}>
      <input {...rest} type="radio" />
      <span className="ed-check-text">
        <span>{label}</span>
        {description ? <span className="ed-check-desc">{description}</span> : null}
      </span>
    </label>
  );
}
