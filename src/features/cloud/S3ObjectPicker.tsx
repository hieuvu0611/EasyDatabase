import { useEffect, useState } from "react";
import { Alert, EmptyState, ListRow, Spinner } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { listS3Backups } from "./s3Api";
import type { RemoteObject } from "./s3Types";

interface Props {
  namespace: string;
  selectedKey: string | null;
  onSelect: (key: string) => void;
}

const formatSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** Backups stored on S3 for one namespace, newest first; click one to select it. */
export function S3ObjectPicker({ namespace, selectedKey, onSelect }: Props) {
  const { t } = useTranslation();
  const [objects, setObjects] = useState<RemoteObject[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let isCurrent = true;
    setObjects(null);
    setError("");
    listS3Backups(namespace)
      .then((items) => isCurrent && setObjects(items))
      .catch((e) => isCurrent && setError(String(e)));
    return () => {
      isCurrent = false;
    };
  }, [namespace]);

  if (error) return <Alert tone="destructive" details={error}>{t("s3ListFailed")}</Alert>;
  if (!objects) {
    return (
      <p className="ed-t-body m-0 flex items-center gap-2 text-[var(--text-secondary)]">
        <Spinner size={15} />
        {t("s3Loading")}
      </p>
    );
  }
  if (objects.length === 0) return <EmptyState size="inline" icon="upload" title={t("s3NoBackups")} />;

  return (
    <div role="listbox" className="max-h-48 overflow-y-auto rounded-[var(--radius-surface-compact)] border border-[var(--separator)]">
      {objects.map((o) => (
        <ListRow
          key={o.key}
          density="comfortable"
          label={<span className="font-mono" title={o.key}>{o.key}</span>}
          description={`${formatSize(o.size)}, ${new Date(o.last_modified).toLocaleString()}`}
          selected={o.key === selectedKey}
          onClick={() => onSelect(o.key)}
        />
      ))}
    </div>
  );
}
