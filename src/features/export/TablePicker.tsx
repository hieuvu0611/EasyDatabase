import { useMemo, useState } from "react";
import { Badge, Button, Checkbox, ListRow, SearchField } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";

interface Props {
  tables: string[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}

/** Left column of Export: filterable list of tables with checkbox rows. */
export function TablePicker({ tables, selected, onChange }: Props) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState("");

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? tables.filter((name) => name.toLowerCase().includes(q)) : tables;
  }, [tables, filter]);

  const toggle = (name: string) => {
    const next = new Set(selected);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onChange(next);
  };

  const selectVisible = () => onChange(new Set([...selected, ...visible]));
  const clearVisible = () => onChange(new Set([...selected].filter((n) => !visible.includes(n))));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="ed-field-label">{t("exportTablesLabel")}</span>
        <Badge size="xs" mono>
          {t("exportSelectedCount").replace("{count}", String(selected.size)).replace("{total}", String(tables.length))}
        </Badge>
      </div>
      <SearchField
        size="sm"
        value={filter}
        onValueChange={setFilter}
        placeholder={t("exportFilterPlaceholder")}
        aria-label={t("exportFilterPlaceholder")}
      />
      <div className="flex gap-1">
        <Button size="sm" variant="borderless" onClick={selectVisible}>{t("exportSelectAll")}</Button>
        <Button size="sm" variant="borderless" onClick={clearVisible}>{t("exportSelectNone")}</Button>
      </div>
      <div className="max-h-[280px] min-h-[160px] flex-1 overflow-y-auto rounded-[var(--radius-surface-compact)] border border-[var(--separator)] p-1">
        {visible.length === 0 ? (
          <p className="ed-t-body m-0 p-3 text-[var(--text-tertiary)]">{t("exportNoTables")}</p>
        ) : (
          visible.map((name) => (
            <ListRow
              key={name}
              density="compact"
              label={<span className="font-mono" title={name}>{name}</span>}
              leading={
                <span onClick={(e) => e.stopPropagation()}>
                  <Checkbox checked={selected.has(name)} onChange={() => toggle(name)} aria-label={name} />
                </span>
              }
              selected={selected.has(name)}
              onClick={() => toggle(name)}
            />
          ))
        )}
      </div>
    </div>
  );
}
