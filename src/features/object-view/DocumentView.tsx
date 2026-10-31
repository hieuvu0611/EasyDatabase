import { useState } from "react";
import { Alert, Button, Checkbox, EmptyState, Pagination, Spinner } from "../../shared/ds";
import type { OpenObject } from "../../stores/workspaceStore";
import { FilterBar } from "../../components/FilterBar";
import { useTranslation } from "../../hooks/useTranslation";
import { useDocumentData } from "./useDocumentData";
import { DocumentCard } from "./DocumentCard";
import { DocumentFilterField } from "./DocumentFilterField";
import { BulkDeleteDialog, InsertDocumentForm } from "./DocumentDialogs";
import { ObjectViewToolbar } from "./ObjectViewToolbar";
import { serializeDocPkKey } from "./documentFieldTypes";

/** Minimum card width; cards fill the row (auto-fill) so wide windows show 2-3 columns. */
const CARD_MIN_WIDTH = 280;

export function DocumentView({ object }: { object: OpenObject }) {
  const { t } = useTranslation();
  const d = useDocumentData(object);
  const [showInsert, setShowInsert] = useState(false);
  const [showBulkDelete, setShowBulkDelete] = useState(false);
  const { result, isMongo } = d;

  const insertLabel = isMongo ? t("docInsertDocument") : t("docInsertRow");
  const insertForm = (
    <InsertDocumentForm
      objectId={object.id}
      onInsert={async (json) => { await d.handleInsert(json); setShowInsert(false); }}
      onCancel={() => setShowInsert(false)}
    />
  );

  const renderBody = () => {
    if (d.loading && !result) {
      return <div className="h-full flex items-center justify-center"><Spinner size={20} /></div>;
    }
    if (d.error) return <Alert tone="destructive" details={d.error}>{d.error.split("\n")[0]}</Alert>;
    if (!result || result.rows.length === 0) {
      const title = result
        ? (isMongo ? t("docNoDocuments") : t("docNoRows"))
        : (isMongo ? t("docSelectCollection") : t("docSelectTable"));
      return (
        <EmptyState
          title={title}
          actions={showInsert ? insertForm : <Button icon="plus" onClick={() => setShowInsert(true)}>{insertLabel}</Button>}
        />
      );
    }
    return (
      <div className="flex flex-col gap-3">
        <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_MIN_WIDTH}px, 1fr))`, alignItems: "start" }}>
          {d.docs.slice(0, d.renderedCount).map((doc, i) => {
            const pk =
              doc[d.primaryKey] !== undefined
                ? doc[d.primaryKey]
                : doc._id !== undefined
                ? doc._id
                : doc.id;
            const serializedPk = pk !== undefined && pk !== null ? serializeDocPkKey(pk) : "";
            const rowId = serializedPk || String(i);
            return (
              <DocumentCard
                key={rowId}
                objectId={object.id}
                doc={doc}
                index={d.page * d.pageSize + i}
                primaryKey={d.primaryKey}
                onDelete={d.handleDelete}
                onEdit={d.handleEdit}
                onUpdateField={d.handleUpdateField}
                isSelected={serializedPk ? d.selectedIds.has(serializedPk) : false}
                onToggleSelect={d.onToggleSelect}
                isMongo={isMongo}
              />
            );
          })}
        </div>
        {showInsert ? insertForm : <Button icon="plus" onClick={() => setShowInsert(true)}>{insertLabel}</Button>}
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <ObjectViewToolbar object={object} onRefresh={() => d.setRefreshKey((k) => k + 1)} isRefreshing={d.loading}>
        {isMongo ? null : (
          <DocumentFilterField initialFilter={d.appliedFilter} onApply={(f) => { d.setAppliedFilter(f); d.setPage(0); }} />
        )}
        {result && result.rows.length > 0 ? (
          <Checkbox
            aria-label={t("docSelectAll")}
            checked={d.isAllSelected}
            onChange={(e) => d.setSelectedIds(e.target.checked ? new Set(d.allPageIds) : new Set())}
          />
        ) : null}
        {d.selectedIds.size > 0 ? (
          <Button size="sm" variant="destructive" icon="trash" onClick={() => setShowBulkDelete(true)}>
            {t("docDeleteSelected").replace("{n}", String(d.selectedIds.size))}
          </Button>
        ) : null}
      </ObjectViewToolbar>
      {isMongo ? (
        <FilterBar
          columns={d.columns.map((c) => c.name)}
          columnMeta={d.columns.map((c) => ({ name: c.name, data_type: c.data_type }))}
          tableName={object.table}
          filters={[]}
          onChange={() => {}}
          onApply={d.handleApplyFilter}
          onClear={d.handleClearFilter}
          isMongo={true}
          mongoFilter={d.mongoFilter}
          onMongoFilterChange={d.setMongoFilter}
          mongoProject={d.mongoProject}
          onMongoProjectChange={d.setMongoProject}
          mongoSort={d.mongoSort}
          onMongoSortChange={d.setMongoSort}
          mongoSkip={d.mongoSkip}
          onMongoSkipChange={d.setMongoSkip}
          mongoLimit={d.mongoLimit}
          onMongoLimitChange={d.setMongoLimit}
          hasActiveFilter={
            (d.mongoFilter.trim() !== "" && d.mongoFilter.trim() !== "{}") ||
            d.mongoProject.trim() !== "" ||
            d.mongoSort.trim() !== "" ||
            d.mongoSkip > 0 ||
            d.mongoLimit > 0
          }
        />
      ) : null}

      <div className="flex-1 overflow-auto p-3 min-h-0">{renderBody()}</div>

      <Pagination
        page={d.page + 1}
        pageSize={d.pageSize}
        total={d.totalRows ?? result?.rows.length ?? 0}
        onPageChange={(p) => d.handlePageChange(p - 1)}
        onPageSizeChange={d.handlePageSizeChange}
      />
      {showBulkDelete ? (
        <BulkDeleteDialog
          count={d.selectedIds.size}
          onConfirm={() => { setShowBulkDelete(false); void d.handleBulkDelete(); }}
          onCancel={() => setShowBulkDelete(false)}
        />
      ) : null}
    </div>
  );
}
