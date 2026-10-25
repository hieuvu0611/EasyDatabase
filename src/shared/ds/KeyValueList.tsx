import { Fragment } from "react";
import { useTranslation } from "../../hooks/useTranslation";

export interface KeyValueListProps {
  data: Record<string, unknown>;
  maxRows?: number;
}

function kvType(v: unknown): string {
  return v === null ? "null" : typeof v;
}

function kvText(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "string") return `"${v}"`;
  if (typeof v === "object") return Array.isArray(v) ? `Array(${v.length})` : "{…}";
  return String(v);
}

export function KeyValueList({ data, maxRows }: KeyValueListProps) {
  const { t } = useTranslation();
  const keys = Object.keys(data || {});
  const max = maxRows || keys.length;
  return (
    <div className="ed-kv">
      {keys.slice(0, max).map((k) => (
        <Fragment key={k}>
          <span className="ed-kv-k">{k}</span>
          <span className={`ed-kv-v t-${kvType(data[k])}`} title={kvText(data[k])}>{kvText(data[k])}</span>
        </Fragment>
      ))}
      {keys.length > max ? (
        <span className="ed-kv-more">{t("dsDataMoreFields").replace("{n}", String(keys.length - max))}</span>
      ) : null}
    </div>
  );
}
