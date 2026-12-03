import { Alert, Spinner } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import type { OpenObject } from "../../stores/workspaceStore";
import { DataGrid } from "./DataGrid";
import { ObjectViewToolbar } from "./ObjectViewToolbar";
import { useDataGridData } from "./useDataGridData";

/** Table view: loads the table (useDataGridData) and renders the grid with its toolbar and footer. */
export function DataGridShell({ object }: { object: OpenObject }) {
  const { t } = useTranslation();
  const d = useDataGridData(object);

  if (d.metaError) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <ObjectViewToolbar object={object} onRefresh={d.refresh} isRefreshing={d.isFetching} />
        <div className="p-4">
          <Alert tone="destructive" details={d.metaError}>
            {t("gridLoadFailed")}
          </Alert>
        </div>
      </div>
    );
  }
  if (!d.result && d.isFetching) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <ObjectViewToolbar object={object} onRefresh={d.refresh} isRefreshing />
        <div className="p-4 flex items-center gap-2 text-muted">
          <Spinner size={16} /> {t("loadingStatus")}
        </div>
      </div>
    );
  }
  if (!d.result) return null;

  return (
    <DataGrid
      result={d.result}
      object={object}
      columns={d.columns}
      primaryKey={d.primaryKey}
      foreignKeys={d.foreignKeys}
      fkOptions={d.fkOptions}
      totalRows={d.totalRows}
      page={d.page}
      onPageChange={d.setPage}
      onRefresh={d.refresh}
      pageSize={d.pageSize}
      onPageSizeChange={d.setPageSize}
      sortColumn={d.sortColumn}
      sortDirection={d.sortDirection}
      onSortToggle={d.handleSortToggle}
      filterText={d.appliedFilter}
      orderBy={d.customOrderBy}
      isFilterPaused={d.isFilterPaused}
      filterError={d.filterError}
      onApplyFilter={d.handleApplyFilter}
      onOrderByChange={d.setCustomOrderBy}
      onTogglePauseFilter={d.handleTogglePause}
      onClearFilter={d.handleClearFilter}
      isSaving={d.isSaving}
      isFetching={d.isFetching}
      autoReload={d.autoReload}
      autoReloadInterval={d.autoReloadInterval}
      onAutoReloadToggle={d.setAutoReload}
      onAutoReloadIntervalChange={d.setAutoReloadInterval}
      onFkClick={d.handleFkClick}
      onSaveBatch={d.handleSaveBatch}
    />
  );
}
