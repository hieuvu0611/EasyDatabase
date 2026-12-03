import type { ReactNode } from "react";
import { Button, FormField, Input } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface Props {
  label: string;
  value: string;
  onChange: (next: string) => void;
  onBrowse: () => void;
  placeholder?: string;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  /** Replaces the Browse button label tooltip. */
  title?: string;
  extraTrailing?: ReactNode;
}

/** A path text field with an inline Browse action; shared by Backup, Restore and Checkpoint. */
export function PathField({ label, value, onChange, onBrowse, placeholder, hint, error, required, title, extraTrailing }: Props) {
  const { t } = useTranslation();
  return (
    <FormField label={label} hint={hint} error={error} required={required}>
      <Input
        mono
        value={value}
        title={title}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        trailing={
          <>
            {extraTrailing}
            <Button size="sm" variant="borderless" icon="folder" onClick={onBrowse}>{t("browseBtn")}</Button>
          </>
        }
      />
    </FormField>
  );
}
