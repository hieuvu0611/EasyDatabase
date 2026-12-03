import { useState } from "react";
import { Badge, Button, ConfirmDialog, Pagination } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface PagerProps {
  /** 0-based page index. */
  page: number;
  pageSize: number;
  /** Total matching rows; null while unknown (falls back to the rows shown). */
  total: number | null;
  shownRows: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

/** Panel footer shared by the paginated views: range + page size + pager (the only place row counts show). */
export function PanelPager({ page, pageSize, total, shownRows, onPageChange, onPageSizeChange }: PagerProps) {
  return (
    <div className="shrink-0">
      <Pagination
        page={page + 1}
        pageSize={pageSize}
        total={total ?? page * pageSize + shownRows}
        onPageChange={(p) => onPageChange(p - 1)}
        onPageSizeChange={onPageSizeChange}
      />
    </div>
  );
}

interface ChangesBarProps {
  inserted: number;
  modified: number;
  deleted: number;
  isSaving: boolean;
  onRevert: () => void;
  onSave: () => void;
}

/** Staged-edit bar: counts as neutral/tone badges, Revert (secondary) + Save (the single primary). */
export function ChangesBar({ inserted, modified, deleted, isSaving, onRevert, onSave }: ChangesBarProps) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  return (
    <>
    <div className="flex items-center justify-between gap-3 px-4 py-2 bg-surface border-t border-separator shrink-0">
      <span className="flex items-center gap-2 text-muted">
        <span>{t("gridUnsavedChanges")}</span>
        {inserted > 0 && <Badge tone="success">{t("gridInsertedCount").replace("{n}", String(inserted))}</Badge>}
        {modified > 0 && <Badge tone="warning">{t("gridModifiedCount").replace("{n}", String(modified))}</Badge>}
        {deleted > 0 && <Badge tone="destructive">{t("gridDeletedCount").replace("{n}", String(deleted))}</Badge>}
      </span>
      <span className="flex items-center gap-2">
        <Button size="sm" variant="borderless" onClick={onRevert} disabled={isSaving}>
          {t("gridRevert")}
        </Button>
        <Button size="sm" variant="primary" onClick={() => setConfirming(true)} loading={isSaving}>
          {t("gridSaveChanges")}
        </Button>
      </span>
    </div>
    {confirming && <ConfirmDialog open tone={deleted > 0 ? "destructive" : "accent"} title={t("reviewBatchTitle")} subtitle={t("batchConfirmDesc")}
      impact={[
        { label: t("batchConfirmInserts"), value: inserted },
        { label: t("batchConfirmModified"), value: modified },
        { label: t("batchConfirmDeletes"), value: deleted },
      ]}
      confirmLabel={t("applyChangesBtn")} cancelLabel={t("cancelButton")}
      onCancel={() => setConfirming(false)} onConfirm={() => { setConfirming(false); onSave(); }} />}
    </>
  );
}
