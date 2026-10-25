import type { ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { TONE_ICON, type AlertTone } from "./Alert";
import { Button } from "./Button";
import { cx } from "./cx";
import { renderIcon } from "./Icon";
import { IconButton } from "./IconButton";
import { Spinner } from "./Spinner";

export interface ToastProps {
  tone?: AlertTone;
  title: ReactNode;
  description?: ReactNode;
  action?: { label: string; onClick?: () => void };
  loading?: boolean;
  onDismiss?: () => void;
}

function ToastRoot({ tone = "info", title, description, action, loading, onDismiss }: ToastProps) {
  const { t } = useTranslation();
  return (
    <div className={cx("ed-toast", `ed-toast-${tone}`)} role={tone === "destructive" ? "alert" : "status"}>
      <span className="ed-toast-glyph">{loading ? <Spinner size={14} /> : renderIcon(TONE_ICON[tone], 16)}</span>
      <div className="ed-toast-main">
        <div className="ed-toast-title">{title}</div>
        {description ? <div className="ed-toast-desc">{description}</div> : null}
        {action ? (
          <div className="ed-toast-action">
            <Button size="sm" variant="secondary" onClick={action.onClick}>{action.label}</Button>
          </div>
        ) : null}
      </div>
      {onDismiss ? <IconButton icon="x" label={t("dsDismiss")} onClick={onDismiss} tooltip={false} /> : null}
    </div>
  );
}

function ToastStack({ children }: { children?: ReactNode }) {
  return <div className="ed-toast-stack" aria-live="polite">{children}</div>;
}

export const Toast = Object.assign(ToastRoot, { Stack: ToastStack });
