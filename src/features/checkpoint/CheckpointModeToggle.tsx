import { Link2, Save } from "lucide-react";
import { FormField, SegmentedControl } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

export type CheckpointMode = "backup" | "link";

interface Props {
  value: CheckpointMode;
  onChange: (next: CheckpointMode) => void;
}

/** Run a new backup, or link a backup file that already exists. */
export function CheckpointModeToggle({ value, onChange }: Props) {
  const { t } = useTranslation();
  const hint = value === "backup" ? t("checkpointModeBackupHint") : t("checkpointModeLinkHint");
  return (
    <FormField label={t("checkpointModeLabel")} hint={hint}>
      <SegmentedControl
        size="sm"
        fullWidth
        label={t("checkpointModeLabel")}
        value={value}
        onChange={(v) => onChange(v as CheckpointMode)}
        options={[
          { value: "backup", label: t("checkpointModeBackup"), icon: <Save size={14} style={{ color: "var(--icon-blue)" }} /> },
          { value: "link", label: t("checkpointModeLink"), icon: <Link2 size={14} style={{ color: "var(--icon-teal)" }} /> },
        ]}
      />
    </FormField>
  );
}
