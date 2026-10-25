import type { Ref, TextareaHTMLAttributes } from "react";
import { cx } from "./cx";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  mono?: boolean;
  /** React 19: ref is a regular prop and reaches the inner <textarea> through ...rest. */
  ref?: Ref<HTMLTextAreaElement>;
}

export function Textarea({ invalid, mono, className, ...rest }: TextareaProps) {
  return (
    <div
      className={cx(
        "ed-input",
        "ed-input-area",
        invalid && "is-invalid",
        rest.disabled && "is-disabled",
        mono && "is-mono",
        className,
      )}
    >
      <textarea spellCheck={false} aria-invalid={invalid ? "true" : undefined} {...rest} />
    </div>
  );
}
