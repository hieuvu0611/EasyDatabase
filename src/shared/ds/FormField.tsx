import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { Icon } from "./Icon";

interface FieldChildProps {
  id?: string;
  invalid?: boolean;
  "aria-describedby"?: string;
}

export interface FormFieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  optional?: boolean | string;
  layout?: "vertical" | "horizontal";
  children: ReactElement;
}

export function FormField({ label, hint, error, required, optional, layout = "vertical", children }: FormFieldProps) {
  const { t } = useTranslation();
  const id = useId();
  const hintId = `${id}-h`;
  const isHorizontal = layout === "horizontal";

  const child = isValidElement<FieldChildProps>(children)
    ? cloneElement(children, {
        id: children.props.id || id,
        invalid: children.props.invalid || Boolean(error),
        "aria-describedby": hintId,
      })
    : children;

  const labels = (
    <div className="ed-field-labels">
      <label className="ed-field-label" htmlFor={id}>
        {label}
        {required ? (
          <span className="ed-field-req" aria-hidden>
            *
          </span>
        ) : null}
        {optional ? (
          <span className="ed-field-opt">{optional === true ? t("dsFormFieldOptional") : optional}</span>
        ) : null}
      </label>
      {isHorizontal && hint ? (
        <div className="ed-field-hint" id={hintId}>
          {hint}
        </div>
      ) : null}
    </div>
  );

  const messages = error ? (
    <div className="ed-field-error" id={hintId} role="alert">
      <Icon name="x-circle" size={14} />
      {error}
    </div>
  ) : !isHorizontal && hint ? (
    <div className="ed-field-hint" id={hintId}>
      {hint}
    </div>
  ) : null;

  if (isHorizontal) {
    return (
      <div className="ed-field ed-field-h">
        {labels}
        <div className="ed-field-control">
          {child}
          {messages}
        </div>
      </div>
    );
  }
  return (
    <div className="ed-field">
      {labels}
      {child}
      {messages}
    </div>
  );
}
