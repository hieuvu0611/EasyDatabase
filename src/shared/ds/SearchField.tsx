import type { ChangeEventHandler, KeyboardEvent } from "react";
import { cx } from "./cx";
import { Input, type InputProps } from "./Input";
import { Kbd } from "./Kbd";
import { Spinner } from "./Spinner";

export interface SearchFieldProps extends Omit<InputProps, "onChange" | "value"> {
  value: string;
  onValueChange: (v: string) => void;
  loading?: boolean;
  shortcut?: string;
  onChange?: ChangeEventHandler<HTMLInputElement>;
}

export function SearchField({
  value,
  onValueChange,
  loading,
  shortcut,
  onChange,
  onKeyDown,
  size = "sm",
  className,
  ...rest
}: SearchFieldProps) {
  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && value) {
      e.stopPropagation();
      onValueChange("");
    }
    onKeyDown?.(e);
  };

  return (
    <Input
      type="search"
      role="searchbox"
      {...rest}
      size={size}
      className={cx("ed-search", className)}
      value={value}
      leadingIcon="search"
      onChange={(e) => {
        onValueChange(e.target.value);
        onChange?.(e);
      }}
      onKeyDown={handleKeyDown}
      onClear={() => onValueChange("")}
      trailing={loading ? <Spinner size={14} /> : !value && shortcut ? <Kbd>{shortcut}</Kbd> : null}
    />
  );
}
