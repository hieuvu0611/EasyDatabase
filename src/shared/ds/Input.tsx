import { useState, type InputHTMLAttributes, type ReactNode, type Ref } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import { IconButton } from "./IconButton";
import { Spinner } from "./Spinner";
import { ICON_BY_SIZE } from "./primitiveUtils";
import type { IconRef } from "./types";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  size?: "sm" | "md";
  leadingIcon?: IconRef;
  trailing?: ReactNode;
  onClear?: () => void;
  invalid?: boolean;
  mono?: boolean;
  loading?: boolean;
  /** forwarded to the inner <input> */
  ref?: Ref<HTMLInputElement>;
}

export function Input({
  size = "md",
  leadingIcon,
  trailing,
  onClear,
  invalid,
  mono,
  loading,
  className,
  style,
  ...rest
}: InputProps) {
  const { t } = useTranslation();
  const [reveal, setReveal] = useState(false);
  const secret = rest.type === "password";
  const inputType = secret ? (reveal ? "text" : "password") : rest.type;
  const showClear = Boolean(onClear && rest.value);
  const hasTrailing = Boolean(trailing || secret || loading || showClear);

  return (
    <div
      className={cx(
        "ed-input",
        size === "sm" && "ed-input-sm",
        invalid && "is-invalid",
        rest.disabled && "is-disabled",
        rest.readOnly && "is-readonly",
        rest.type === "number" && "is-numeric",
        mono && "is-mono",
        className,
      )}
      style={style}
      aria-busy={loading ? "true" : undefined}
    >
      {renderIcon(leadingIcon, ICON_BY_SIZE[size])}
      <input
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-invalid={invalid ? "true" : undefined}
        {...rest}
        type={inputType}
      />
      {hasTrailing ? (
        <span className="ed-input-trailing">
          {loading ? <Spinner size={14} /> : null}
          {showClear ? (
            <IconButton icon="x" label={t("dsInputClear")} onClick={onClear} tooltip={false} />
          ) : null}
          {secret ? (
            <IconButton
              icon={reveal ? "eye-off" : "eye"}
              label={reveal ? t("dsInputHidePassword") : t("dsInputShowPassword")}
              onClick={() => setReveal((v) => !v)}
              tooltip={false}
            />
          ) : null}
          {trailing}
        </span>
      ) : null}
    </div>
  );
}
