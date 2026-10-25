import { useState, type ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { Button } from "./Button";
import { cx } from "./cx";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";

export type AlertTone = "info" | "success" | "warning" | "destructive";

export interface AlertProps {
  tone?: AlertTone;
  title?: ReactNode;
  children?: ReactNode;
  /** raw DB error; collapsible + Copy */
  details?: string;
  detailsLabel?: string;
  actions?: ReactNode;
  onDismiss?: () => void;
  compact?: boolean;
  icon?: string;
}

export const TONE_ICON: Record<AlertTone, string> = {
  info: "info",
  success: "check-circle",
  warning: "alert",
  destructive: "x-circle",
};

export function Alert({
  tone = "info", title, children, details, detailsLabel, actions, onDismiss, compact, icon,
}: AlertProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!details) return;
    try {
      await navigator.clipboard.writeText(details);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className={cx("ed-alert", `ed-alert-${tone}`, compact && "ed-alert-compact")}
      role={tone === "destructive" ? "alert" : "status"}
    >
      <Icon name={icon ?? TONE_ICON[tone]} size={16} />
      <div className="ed-alert-main">
        {title ? <div className="ed-alert-title">{title}</div> : null}
        {children ? <div className="ed-alert-desc">{children}</div> : null}
        {details ? (
          <details className="ed-alert-details">
            <summary>
              <Icon name="chevron-right" size={14} />
              {detailsLabel ?? t("dsDetails")}
            </summary>
            <pre>{details}</pre>
            <div style={{ marginTop: 6 }}>
              <Button size="sm" variant="borderless" icon={copied ? "check" : "copy"} onClick={copy}>
                {copied ? t("dsCopied") : t("dsCopyError")}
              </Button>
            </div>
          </details>
        ) : null}
        {actions ? <div className="ed-alert-actions">{actions}</div> : null}
      </div>
      {onDismiss ? <IconButton icon="x" label={t("dsDismiss")} onClick={onDismiss} tooltip={false} /> : null}
    </div>
  );
}
