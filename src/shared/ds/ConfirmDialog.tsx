import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { Alert } from "./Alert";
import { Button, type ButtonProps } from "./Button";
import { cx } from "./cx";
import { FormField } from "./FormField";
import { Input } from "./Input";
import { Modal } from "./Modal";
import type { IconRef } from "./types";

type ImpactTone = "success" | "warning" | "destructive";

export interface ConfirmDialogProps {
  open?: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  children?: ReactNode;
  impact?: Array<{ label: string; value: ReactNode; tone?: ImpactTone }>;
  alert?: { title?: ReactNode; body: ReactNode };
  confirmLabel: string;
  cancelLabel?: string;
  confirmIcon?: IconRef;
  /** level 4: user must type this exactly */
  confirmText?: string;
  tone?: "destructive" | "warning" | "accent";
  variant?: ButtonProps["variant"];
  loading?: boolean;
  icon?: IconRef;
  onConfirm: () => void;
  onCancel: () => void;
  inline?: boolean;
}

export function ConfirmDialog({
  open, title, subtitle, children, impact, alert, confirmLabel, cancelLabel, confirmIcon, confirmText,
  tone = "destructive", variant, loading, icon, onConfirm, onCancel, inline,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState("");
  useEffect(() => {
    if (!open) setTyped("");
  }, [open]);
  const isDestructive = tone === "destructive";
  const isConfirmed = !confirmText || typed === confirmText;
  const prefix = t("dsTypeToConfirmPrefix");
  const suffix = t("dsTypeToConfirmSuffix");

  return (
    <Modal
      open={open}
      inline={inline}
      size="sm"
      className="ed-modal-alert"
      iconSize="lg"
      role="alertdialog"
      icon={icon ?? (isDestructive ? "alert" : "info")}
      tone={tone}
      title={title}
      subtitle={subtitle}
      onClose={onCancel}
      dismissible={false}
      footer={
        <>
          <Button onClick={onCancel} data-autofocus>{cancelLabel ?? t("dsCancel")}</Button>
          <Button
            variant={variant ?? (isDestructive ? "destructive-primary" : "primary")}
            icon={confirmIcon}
            loading={loading}
            disabled={!isConfirmed}
            disabledReason={isConfirmed ? undefined : `${prefix} ${confirmText} ${suffix}`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
      {impact ? (
        <div className="ed-confirm-impact">
          {impact.map((s, i) => (
            <div key={i} className={cx("ed-confirm-stat", s.tone)}>
              <b>{s.value}</b>
              <span>{s.label}</span>
            </div>
          ))}
        </div>
      ) : null}
      {alert ? <Alert tone={isDestructive ? "destructive" : "warning"} title={alert.title}>{alert.body}</Alert> : null}
      {confirmText ? (
        <FormField
          label={
            <span>
              {prefix} <code style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>{confirmText}</code> {suffix}
            </span>
          }
        >
          <Input value={typed} mono onChange={(e) => setTyped(e.target.value)} placeholder={confirmText} />
        </FormField>
      ) : null}
    </Modal>
  );
}
