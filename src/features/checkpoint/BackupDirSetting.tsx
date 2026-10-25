import { open as nativeOpen } from "@tauri-apps/plugin-dialog";
import { Button } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import { PathField } from "../cloud/PathField";

interface Props {
  value: string | null;
  onChange: (dir: string | null) => void;
}

/** Settings row: the folder checkpoint backups default to. */
export function BackupDirSetting({ value, onChange }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();

  const handleBrowse = async () => {
    try {
      const selected = await nativeOpen({ directory: true, defaultPath: value ?? undefined });
      if (typeof selected === "string") onChange(selected);
    } catch (e) {
      toast(`${t("failedSaveDialog")}: ${e}`, "error");
    }
  };

  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <PathField
          label={t("backupDirLabel")}
          value={value ?? ""}
          placeholder={t("backupDirNotSet")}
          hint={t("backupDirHint")}
          onChange={(next) => onChange(next.trim() ? next : null)}
          onBrowse={() => void handleBrowse()}
        />
      </div>
      {value && <Button variant="borderless" onClick={() => onChange(null)}>{t("clearBtn")}</Button>}
    </div>
  );
}
