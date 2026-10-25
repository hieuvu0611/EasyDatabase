import { useId, useRef, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { IconTile } from "./IconTile";
import type { IconRef, Tone } from "./types";
import { useFocusTrap } from "./useFocusTrap";

export interface ModalProps {
  open?: boolean;
  onClose?: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: IconRef;
  tone?: Tone;
  /** sheet width: sm 420 · md 540 · lg 780 · xl 1000 */
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
  iconSize?: "sm" | "md" | "lg";
  footer?: ReactNode;
  footerStart?: ReactNode;
  dirty?: boolean;
  dismissible?: boolean;
  inline?: boolean;
  role?: "dialog" | "alertdialog";
  children?: ReactNode;
  minWidth?: number;
  minHeight?: number;
  height?: number | string;
  style?: CSSProperties;
}

const DEFAULT_MIN_WIDTH = 320;
const DEFAULT_MIN_HEIGHT = 180;

/** Card is `flex flex-col`, user-resizable (`resize: both; overflow: hidden` in ds.css), body scrolls. */
export function Modal({
  open = true, onClose, title, subtitle, icon, tone = "accent", size = "md", className,
  iconSize = "lg", footer, footerStart, dirty, dismissible = true, inline, role = "dialog",
  children, minWidth = DEFAULT_MIN_WIDTH, minHeight = DEFAULT_MIN_HEIGHT, height, style,
}: ModalProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useFocusTrap(ref, open && !inline, onClose);
  if (!open) return null;

  const dialog = (
    <div
      ref={ref}
      role={role}
      aria-modal="true"
      aria-labelledby={`${id}-t`}
      aria-describedby={subtitle ? `${id}-s` : undefined}
      className={cx("ed-modal", `ed-modal-${size}`, className)}
      style={{ minWidth, minHeight, height, ...style }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <header className="ed-modal-head">
        {icon ? <IconTile icon={icon} tone={tone} size={iconSize} /> : null}
        <div className="ed-modal-titles">
          <h2 className="ed-modal-title" id={`${id}-t`}>{title}</h2>
          {subtitle ? <p className="ed-modal-sub" id={`${id}-s`}>{subtitle}</p> : null}
        </div>
        {onClose ? (
          <IconButton icon={<Icon name="x" size={18} />} label={t("dsClose")} className="ed-modal-close" onClick={onClose} shortcut="Esc" />
        ) : null}
      </header>
      <div className="ed-modal-body">{children}</div>
      {footer || footerStart ? (
        <footer className="ed-modal-foot">
          <div className="ed-modal-foot-left">{footerStart}</div>
          {footer}
        </footer>
      ) : null}
    </div>
  );

  const backdrop = (
    <div
      className={cx("ed-backdrop", inline && "is-inline")}
      onMouseDown={() => { if (dismissible && !dirty && onClose) onClose(); }}
    >
      {dialog}
    </div>
  );
  return inline ? backdrop : createPortal(backdrop, document.body);
}
