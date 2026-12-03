import { useEffect, useRef, type InputHTMLAttributes, type ReactNode } from "react";
import { cx } from "./cx";

export interface CheckboxProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
  description?: ReactNode;
  indeterminate?: boolean;
}

export function Checkbox({ label, description, indeterminate, className, ...rest }: CheckboxProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);

  const bare = !label && !description;
  return (
    <label className={cx("ed-check", bare && "is-bare", rest.disabled && "is-disabled", className)}>
      <input ref={inputRef} {...rest} type="checkbox" />
      {label ? (
        <span className="ed-check-text">
          <span>{label}</span>
          {description ? <span className="ed-check-desc">{description}</span> : null}
        </span>
      ) : null}
    </label>
  );
}
