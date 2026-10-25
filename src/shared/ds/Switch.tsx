import { useId, type ReactNode } from "react";

/** Applies immediately; use Checkbox for values saved with a form. */
export interface SwitchProps {
  checked: boolean;
  onChange?: (next: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  "aria-label"?: string;
}

export function Switch({ checked, onChange, label, description, disabled, "aria-label": ariaLabel }: SwitchProps) {
  const id = useId();
  const sw = (
    <button
      id={id}
      type="button"
      role="switch"
      className="ed-switch"
      aria-checked={Boolean(checked)}
      disabled={disabled}
      aria-label={label ? undefined : ariaLabel}
      onClick={() => onChange?.(!checked)}
    />
  );
  if (!label) return sw;
  return (
    <div className="ed-switch-row">
      <label htmlFor={id} className="ed-check-text" style={{ cursor: "pointer" }}>
        <span className="ed-field-label">{label}</span>
        {description ? <span className="ed-field-hint">{description}</span> : null}
      </label>
      {sw}
    </div>
  );
}
