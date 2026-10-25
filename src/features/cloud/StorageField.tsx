import { BrandIcon, FormField, SegmentedControl } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { StorageTarget } from "./s3Types";

interface Props {
  value: StorageTarget;
  isS3Available: boolean;
  onChange: (next: StorageTarget) => void;
}

/** Local / S3 choice shared by Backup, Restore, Checkpoint and Export; S3 stays disabled with a visible reason until configured. */
export function StorageField({ value, isS3Available, onChange }: Props) {
  const { t } = useTranslation();
  return (
    <FormField label={t("storageTargetLabel")} hint={isS3Available ? undefined : t("s3NotConfiguredHint")}>
      <SegmentedControl
        size="sm"
        label={t("storageTargetLabel")}
        value={value}
        onChange={(next) => onChange(next as StorageTarget)}
        options={[
          { value: "local", label: t("storageLocal"), icon: <BrandIcon name="folder" /> },
          { value: "s3", label: t("storageS3"), icon: <BrandIcon name="storage-s3" />, disabled: !isS3Available },
        ]}
      />
    </FormField>
  );
}
