import { PlugZap } from "lucide-react";
import { Button, Input } from "../../shared/ds";
import { useToast } from "../../shared/ui/Toast";
import { useTranslation } from "../../hooks/useTranslation";
import type { S3Config } from "../../stores/settingsStore";
import { FIELD_LABEL_CLS, S3AuthFields } from "./S3AuthFields";
import { testS3Connection } from "./s3Api";

interface Props {
  value: S3Config | null;
  onChange: (next: S3Config | null) => void;
}

const NEW_S3_CONFIG: S3Config = {
  endpoint: "",
  region: "us-east-1",
  bucket: "",
  prefix: "easydatabase",
  auth_mode: "default",
  profile: "",
  access_key_id: "",
};

type TextField = "endpoint" | "region" | "bucket" | "prefix";
/** Placeholders are example values (not translated), shown under a translated label. */
const TEXT_FIELDS: { field: TextField; labelKey: "s3Endpoint" | "s3Region" | "s3Bucket" | "s3Prefix"; placeholder: string }[] = [
  { field: "endpoint", labelKey: "s3Endpoint", placeholder: "http://localhost:9000" },
  { field: "region", labelKey: "s3Region", placeholder: "us-east-1" },
  { field: "bucket", labelKey: "s3Bucket", placeholder: "my-backups" },
  { field: "prefix", labelKey: "s3Prefix", placeholder: "easydatabase" },
];

/** Settings row: optional S3 destination offered next to "Local" for backups and checkpoints. */
export function S3Setting({ value, onChange }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();

  const handleTest = async () => {
    try {
      await testS3Connection();
      toast(t("s3TestOk"), "success");
    } catch (e) {
      toast(`${t("s3TestFailed")}: ${e}`, "error");
    }
  };

  return (
    <section className="space-y-3.5">
      <div className="flex items-center justify-between gap-2.5 pb-2.5 border-b border-border/70">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-[var(--radius-md)] bg-accent/10 text-accent">
            <PlugZap size={16} />
          </div>
          <h3 className="text-xs font-semibold text-fg">{t("s3SectionTitle")}</h3>
        </div>
        <label className="flex items-center gap-2 px-3 py-1.5 rounded-[var(--radius-md)] border border-border bg-elevated text-xs font-medium text-fg cursor-pointer select-none hover:bg-hover transition-colors">
          <input
            type="checkbox"
            checked={value !== null}
            onChange={(e) => onChange(e.target.checked ? NEW_S3_CONFIG : null)}
            className="accent-accent w-4 h-4 rounded cursor-pointer"
          />
          {t("s3Enable")}
        </label>
      </div>

      {value && (
        <div className="space-y-3.5 pt-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {TEXT_FIELDS.map(({ field, labelKey, placeholder }) => (
              <label key={field} className="space-y-1">
                <span className={FIELD_LABEL_CLS}>{t(labelKey)}</span>
                <Input
                  value={value[field]}
                  onChange={(e) => onChange({ ...value, [field]: e.target.value })}
                  placeholder={placeholder}
                  title={t(labelKey)}
                  mono
                />
              </label>
            ))}
          </div>
          <S3AuthFields value={value} onChange={onChange} />
          <div className="flex items-center gap-3 pt-1">
            <Button variant="secondary" icon={<PlugZap size={17} style={{ color: "var(--icon-amber)" }} />} onClick={() => void handleTest()}>
              {t("s3TestBtn")}
            </Button>
            <span className="text-desc text-muted">{t("s3SaveSettingsFirst")}</span>
          </div>
        </div>
      )}
    </section>
  );
}
