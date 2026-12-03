import { useId, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { cx } from "./cx";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { IconTile } from "./IconTile";
import type { IconRef, Tone } from "./types";
import { useFocusTrap } from "./useFocusTrap";

export interface DrawerProps {
  open?: boolean;
  onClose?: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: IconRef;
  tone?: Tone;
  /** 280-480 */
  width?: number;
  /** elevated, rounded, inset 8px (below bp-wide) */
  floating?: boolean;
  footer?: ReactNode;
  footerStart?: ReactNode;
  children?: ReactNode;
  inline?: boolean;
}

const DEFAULT_WIDTH = 320;
const MIN_WIDTH = 280;
const MAX_WIDTH = 480;

/** Right-side panel; width is user-resizable via the left-edge handle (280-480). */
export function Drawer({
  open = true, onClose, title, subtitle, icon, tone, width = DEFAULT_WIDTH, floating,
  footer, footerStart, children, inline,
}: DrawerProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLElement>(null);
  const id = useId();
  const [w, setW] = useState(width);
  useFocusTrap(ref, open && !inline, onClose);
  if (!open) return null;

  const startDrag = (e: ReactMouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = w;
    const move = (ev: MouseEvent) => setW(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w0 + (x0 - ev.clientX))));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <aside
      ref={ref}
      role="complementary"
      aria-labelledby={id}
      className={cx("ed-drawer", floating && "is-floating", inline && "is-inline")}
      style={{ "--w": `${w}px` } as CSSProperties}
    >
      <div className="ed-drawer-resize" onMouseDown={startDrag} aria-hidden />
      <header className="ed-modal-head">
        {icon ? <IconTile icon={icon} size="md" tone={tone} /> : null}
        <div className="ed-modal-titles">
          <h2 className="ed-modal-title" id={id}>{title}</h2>
          {subtitle ? <p className="ed-modal-sub">{subtitle}</p> : null}
        </div>
        {onClose ? (
          <IconButton icon={<Icon name="x" size={18} />} label={t("dsClose")} className="ed-modal-close" onClick={onClose} shortcut="Esc" />
        ) : null}
      </header>
      <div className="ed-modal-body">{children}</div>
      {footer ? (
        <footer className="ed-modal-foot">
          <div className="ed-modal-foot-left">{footerStart}</div>
          {footer}
        </footer>
      ) : null}
    </aside>
  );
}
