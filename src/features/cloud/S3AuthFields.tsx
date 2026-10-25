import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { Button, Input } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import type { S3AuthMode, S3Config } from "../../stores/settingsStore";
import { hasS3Secret, saveS3Secret } from "./s3Api";

interface Props {
  value: S3Config;
  onChange: (next: S3Config) => void;
}

export const FIELD_LABEL_CLS = "block text-desc font-medium text-muted";

const AUTH_MODES: { mode: S3AuthMode; labelKey: "s3AuthDefault" | "s3AuthStatic" }[] = [
  { mode: "default", labelKey: "s3AuthDefault" },
  { mode: "static", labelKey: "s3AuthStatic" },
];

/** Machine AWS login (profile) or access key ID + keychain secret. */
export function S3AuthFields({ value, onChange }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [secret, setSecret] = useState("");
  const [isSecretStored, setIsSecretStored] = useState(false);

  useEffect(() => {
    hasS3Secret()
      .then(setIsSecretStored)
      .catch(() => setIsSecretStored(false));
  }, []);

  const handleSaveSecret = async () => {
    try {
      await saveS3Secret(secret);
      setSecret("");
      setIsSecretStored(true);
      toast(t("s3SecretSaved"), "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  return (
    <div className="space-y-2">
      <div className={FIELD_LABEL_CLS}>{t("s3AuthLabel")}</div>
      <div className="flex flex-wrap gap-4" role="radiogroup" aria-label={t("s3AuthLabel")}>
        {AUTH_MODES.map(({ mode, labelKey }) => (
          <label key={mode} className="flex items-center gap-2 text-xs text-fg cursor-pointer select-none">
            <input
              type="radio"
              name="s3-auth-mode"
              checked={value.auth_mode === mode}
              onChange={() => onChange({ ...value, auth_mode: mode })}
              className="accent-accent cursor-pointer"
            />
            {t(labelKey)}
          </label>
        ))}
      </div>

      {value.auth_mode === "default" ? (
        <>
          <label className="block space-y-1">
            <span className={FIELD_LABEL_CLS}>{t("s3ProfileLabel")}</span>
            <Input
              value={value.profile}
              onChange={(e) => onChange({ ...value, profile: e.target.value })}
              placeholder={t("s3ProfilePlaceholder")}
              title={t("s3ProfileLabel")}
              mono
            />
          </label>
          <p className="text-desc text-muted">{t("s3AuthDefaultHint")}</p>
        </>
      ) : (
        <>
          <label className="block space-y-1">
            <span className={FIELD_LABEL_CLS}>{t("s3AccessKeyId")}</span>
            <Input
              value={value.access_key_id}
              onChange={(e) => onChange({ ...value, access_key_id: e.target.value })}
              placeholder="AKIA..."
              title={t("s3AccessKeyId")}
              mono
            />
          </label>
          <span className={FIELD_LABEL_CLS}>{t("s3SecretPlaceholder")}</span>
          <div className="flex gap-2">
            <Input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={t(isSecretStored ? "s3SecretStored" : "s3SecretPlaceholder")}
              aria-label={t("s3SecretPlaceholder")}
              title={t("s3SecretPlaceholder")}
              mono
              className="flex-1"
            />
            <Button variant="borderless" icon={<KeyRound size={17} style={{ color: "var(--icon-amber)" }} />} onClick={() => void handleSaveSecret()} disabled={!secret.trim()}>
              {t("s3SaveSecretBtn")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
