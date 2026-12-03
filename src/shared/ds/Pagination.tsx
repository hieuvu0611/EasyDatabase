import { useTranslation } from "../../hooks/useTranslation";
import { Divider } from "./Divider";
import { IconButton } from "./IconButton";
import { Input } from "./Input";
import { Select } from "./Select";

export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange?: (p: number) => void;
  onPageSizeChange?: (n: number) => void;
  pageSizes?: number[];
  timing?: string;
}

const DEFAULT_PAGE_SIZES = [50, 100, 500, 1000];

export function Pagination({ page: pageProp, pageSize, total: totalProp, onPageChange, onPageSizeChange, pageSizes, timing }: PaginationProps) {
  const { t } = useTranslation();
  const page = pageProp || 1;
  const size = pageSize || 100;
  const total = totalProp || 0;
  const pages = Math.max(1, Math.ceil(total / size));
  const from = total ? (page - 1) * size + 1 : 0;
  const to = Math.min(total, page * size);
  const go = (p: number) => onPageChange?.(Math.min(pages, Math.max(1, p)));

  return (
    <div className="ed-pager" role="navigation" aria-label={t("dsDataPagination")}>
      <span>
        <b>{`${from.toLocaleString()}–${to.toLocaleString()}`}</b> {t("dsDataRangeOf")} <b>{total.toLocaleString()}</b> {t("dsDataRowsUnit")}
      </span>
      {timing ? (<><Divider vertical /><span>{timing}</span></>) : null}
      <span className="ed-pager-spacer" />
      <span className="inline-flex items-center gap-2">
        <span>{t("dsDataRowsLabel")}</span>
        <Select
          size="sm"
          className="ed-pager-size"
          value={String(size)}
          options={(pageSizes ?? DEFAULT_PAGE_SIZES).map(String)}
          onChange={(e) => onPageSizeChange?.(Number(e.target.value))}
          aria-label={t("dsDataRowsPerPage")}
        />
      </span>
      <Divider vertical className="ed-pager-divider" />
      <span className="ed-pager-pages">
        <IconButton icon="chevrons-left" label={t("dsDataFirstPage")} disabled={page <= 1} onClick={() => go(1)} />
        <IconButton icon="chevron-left" label={t("dsDataPreviousPage")} disabled={page <= 1} onClick={() => go(page - 1)} />
        <Input
          size="sm"
          className="ed-pager-input"
          value={String(page)}
          aria-label={t("dsDataPage")}
          onChange={(e) => {
            const n = parseInt(e.target.value, 10);
            if (n) go(n);
          }}
        />
        <span style={{ padding: "0 4px" }}>/ <b>{pages}</b></span>
        <IconButton icon="chevron-right" label={t("dsDataNextPage")} disabled={page >= pages} onClick={() => go(page + 1)} />
        <IconButton icon="chevrons-right" label={t("dsDataLastPage")} disabled={page >= pages} onClick={() => go(pages)} />
      </span>
    </div>
  );
}
