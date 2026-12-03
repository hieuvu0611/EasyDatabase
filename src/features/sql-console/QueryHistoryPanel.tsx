import { useMemo, useState } from "react";
import { Button, ConfirmDialog, EmptyState, ListRow, MenuButton, type MenuEntry } from "../../shared/ds";
import { useTranslation } from "../../hooks/useTranslation";
import { useViewStore } from "../../stores/viewStore";
import { useConnectionStore } from "../connection/connectionStore";

interface Props {
  search: string;
  onReplace: (sql: string) => void;
  onInsert: (sql: string) => void;
  onRun: (sql: string) => void;
}

const firstLine = (sql: string) => sql.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";

/** History list. Entries carry no timestamp/duration/status in the store, so they are not grouped by day. */
export function QueryHistoryPanel({ search, onReplace, onInsert, onRun }: Props) {
  const { t } = useTranslation();
  const queryHistory = useViewStore((s) => s.queryHistory);
  const deleteFromHistory = useViewStore((s) => s.deleteFromHistory);
  const clearHistory = useViewStore((s) => s.clearHistory);
  const savedConnections = useConnectionStore((s) => s.savedConnections);
  const [confirmClear, setConfirmClear] = useState(false);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return queryHistory
      .map((entry, originalIdx) => ({ entry, originalIdx }))
      .filter(({ entry }) => !needle || entry.sql.toLowerCase().includes(needle));
  }, [queryHistory, search]);

  const connName = (id?: string) => (id ? savedConnections.find((c) => c.id === id)?.name : undefined);
  const copy = (sql: string) => { void navigator.clipboard?.writeText(sql); };

  if (filtered.length === 0) {
    return (
      <EmptyState
        size="inline"
        icon="history"
        title={search ? t("noMatches") : t("sqlHistoryEmpty")}
      />
    );
  }

  return (
    <div className="flex flex-col gap-2 min-h-0">
      <div className="flex justify-end">
        <Button size="sm" variant="destructive" icon="trash" onClick={() => setConfirmClear(true)}>
          {t("sqlHistoryClear")}
        </Button>
      </div>
      <div role="listbox" className="flex flex-col">
        {filtered.map(({ entry, originalIdx }) => {
          const rowMenu: MenuEntry[] = [
            { label: t("sqlInsertAtCursor"), icon: "plus", onSelect: () => onInsert(entry.sql) },
            { label: t("sqlReplaceEditor"), icon: "terminal", onSelect: () => onReplace(entry.sql) },
            { label: t("sqlRunSnippet"), icon: "play", onSelect: () => onRun(entry.sql) },
            { label: t("sqlCopySql"), icon: "copy", onSelect: () => copy(entry.sql) },
            { separator: true },
            { label: t("confirmDeleteBtn"), icon: "trash", danger: true, onSelect: () => deleteFromHistory(originalIdx) },
          ];
          return (
            <ListRow
              key={originalIdx}
              label={<span className="ed-t-mono truncate">{firstLine(entry.sql)}</span>}
              description={connName(entry.connId)}
              onClick={() => onReplace(entry.sql)}
              actions={<MenuButton icon="more-h" label={t("dsActions")} items={rowMenu} />}
              contextMenu={rowMenu}
            />
          );
        })}
      </div>
      <ConfirmDialog
        open={confirmClear}
        title={t("sqlHistoryClearTitle")}
        confirmLabel={t("sqlHistoryClear")}
        onConfirm={() => { clearHistory(); setConfirmClear(false); }}
        onCancel={() => setConfirmClear(false)}
      >
        <p>{t("sqlHistoryClearBody").replace("{count}", String(queryHistory.length))}</p>
      </ConfirmDialog>
    </div>
  );
}
