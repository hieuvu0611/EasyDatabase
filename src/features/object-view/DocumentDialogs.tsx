import { useEffect, useState } from "react";
import { Alert, Button, ConfirmDialog, Modal, Textarea } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { useUnsavedDraft } from "../workspace/unsavedWork";

const EMPTY_DOC = "{\n  \n}";
const EDIT_ROWS = 16;
const INSERT_ROWS = 6;

function isValidJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function previewValue(v: unknown): string {
  return String(v ?? "null").slice(0, 40);
}

export function DocDeleteDialog({ doc, index, onConfirm, onCancel }: {
  doc: Record<string, unknown>;
  index: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const impact = Object.entries(doc).slice(0, 3).map(([k, v]) => ({ label: k, value: previewValue(v) }));
  return (
    <ConfirmDialog
      title={t("docDeleteTitle").replace("{n}", String(index + 1))}
      subtitle={t("docDeleteWarning")}
      impact={impact}
      confirmLabel={t("docDelete")}
      cancelLabel={t("docCancel")}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

export function BulkDeleteDialog({ count, onConfirm, onCancel }: {
  count: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      title={t("docDeleteBulkTitle").replace("{n}", String(count))}
      subtitle={t("docDeleteWarning")}
      confirmLabel={t("docDelete")}
      cancelLabel={t("docCancel")}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

export function EditDocumentModal({ objectId, doc, pkValue, onSave, onCancel }: {
  objectId: string;
  doc: Record<string, unknown>;
  pkValue?: unknown;
  onSave: (pkValue: unknown, json: string) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [initialJson] = useState(() => JSON.stringify(doc, null, 2));
  const [json, setJson] = useState(initialJson);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const isValid = isValidJson(json);
  useUnsavedDraft(objectId, json !== initialJson);

  const handleSave = async () => {
    if (!isValid) { setError(t("docFixJson")); return; }
    setError(null);
    setLoading(true);
    try { await onSave(pkValue !== undefined ? pkValue : doc._id, json); }
    catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  };

  return (
    <Modal
      title={t("docEditTitle")}
      subtitle={isValid ? t("docValidJson") : t("docInvalidJson")}
      size="md"
      minWidth={400}
      minHeight={320}
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel}>{t("docCancel")}</Button>
          <Button
            variant="primary"
            loading={loading}
            disabled={!isValid}
            disabledReason={t("docFixJson")}
            onClick={handleSave}
          >
            {t("docSaveChanges")}
          </Button>
        </>
      }
    >
      <Textarea
        mono
        rows={EDIT_ROWS}
        value={json}
        invalid={!isValid}
        aria-label={t("docEditTitle")}
        onChange={(e) => { setJson(e.target.value); setError(null); }}
      />
      {error ? <Alert tone="destructive" compact>{error}</Alert> : null}
    </Modal>
  );
}

export function InsertDocumentForm({ objectId, onInsert, onCancel }: {
  objectId: string;
  onInsert: (json: string) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [json, setJson] = useState(EMPTY_DOC);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const isValid = isValidJson(json);
  useUnsavedDraft(objectId, json !== EMPTY_DOC);

  useEffect(() => setError(null), [json]);

  const handleSubmit = async () => {
    if (!isValid) { setError(t("docInsertInvalid")); return; }
    setError(null);
    setLoading(true);
    try { await onInsert(json); setJson(EMPTY_DOC); }
    catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  };

  return (
    <div className="flex flex-col gap-2 p-3 rounded-[var(--radius-surface)] bg-[var(--surface-secondary)]">
      <div className="flex items-center justify-between ed-t-caption">
        <span>{t("docNewDocument")}</span>
        <span>{isValid ? t("docValidJson") : t("docInvalidJson")}</span>
      </div>
      <Textarea mono rows={INSERT_ROWS} value={json} invalid={!isValid} aria-label={t("docNewDocument")} onChange={(e) => setJson(e.target.value)} />
      {error ? <Alert tone="destructive" compact>{error}</Alert> : null}
      <div className="flex gap-2">
        <Button variant="primary" size="sm" loading={loading} disabled={!isValid} disabledReason={t("docInsertInvalid")} onClick={handleSubmit}>
          {t("docInsertDocument")}
        </Button>
        <Button size="sm" variant="borderless" onClick={onCancel}>{t("docCancel")}</Button>
      </div>
    </div>
  );
}
