import { useEffect, useMemo, useState } from "react";
import { Button, EmptyState, FormField, Input, ListRow, MenuButton, SectionLabel, type MenuEntry } from "../../shared/ds";
import { useSavedQueries } from "../../hooks/useSavedQueries";
import { useTranslation } from "../../hooks/useTranslation";
import type { SavedQuery } from "../../stores/savedQueriesStore";
import { bucketKey, groupByDay, type DayBucket } from "./groupByDay";

interface Props {
  search: string;
  currentSql: string;
  getCurrentSql?: () => string;
  onReplace: (sql: string) => void;
  onInsert: (sql: string) => void;
  onRun: (sql: string) => void;
}

const firstLine = (sql: string) => sql.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";

function useBucketLabel() {
  const { t } = useTranslation();
  return (b: DayBucket): string =>
    b === "today" ? t("sqlToday") : b === "yesterday" ? t("sqlYesterday") : b === "unknown" ? t("sqlEarlier") : b.date;
}

function RenameRow({ query, onSave, onCancel }: {
  query: SavedQuery;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(query.name);
  return (
    <div className="px-2 py-1">
      <Input
        autoFocus
        size="sm"
        value={name}
        aria-label={t("tabRename")}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => (name.trim() && name.trim() !== query.name ? onSave(name.trim()) : onCancel())}
        onKeyDown={(e) => {
          if (e.key === "Enter") (name.trim() ? onSave(name.trim()) : onCancel());
          if (e.key === "Escape") onCancel();
        }}
      />
    </div>
  );
}

/** Snippets list (saved queries) grouped by creation day. Search text is owned by the drawer. */
export function SavedQueriesPanel({ search, currentSql, getCurrentSql, onReplace, onInsert, onRun }: Props) {
  const { t } = useTranslation();
  const bucketLabel = useBucketLabel();
  const { queries, load, save, remove, update } = useSavedQueries();
  const [saveName, setSaveName] = useState("");
  const [showSaveForm, setShowSaveForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => { load(); }, [load]);

  const handleSave = async () => {
    const sqlToSave = (getCurrentSql ? getCurrentSql() : currentSql).trim();
    if (!saveName.trim() || !sqlToSave) return;
    setSaving(true);
    try {
      await save(saveName.trim(), sqlToSave);
      setSaveName("");
      setShowSaveForm(false);
    } finally {
      setSaving(false);
    }
  };

  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const filtered = needle
      ? queries.filter((q) => q.name.toLowerCase().includes(needle) || q.sql.toLowerCase().includes(needle))
      : queries;
    return groupByDay(filtered, (q) => q.created_at);
  }, [queries, search]);

  const copy = (sql: string) => { void navigator.clipboard?.writeText(sql); };

  return (
    <div className="flex flex-col gap-2 min-h-0">
      {showSaveForm ? (
        <FormField label={t("snippetNamePlaceholder")}>
          <div className="flex flex-col gap-2">
          <Input
            autoFocus
            size="sm"
            value={saveName}
            placeholder={t("snippetNamePlaceholder")}
            onChange={(e) => setSaveName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSave();
              if (e.key === "Escape") { setShowSaveForm(false); setSaveName(""); }
            }}
          />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" icon="check" loading={saving} disabled={!saveName.trim()} onClick={handleSave}>
              {t("saveButton")}
            </Button>
            <Button size="sm" onClick={() => { setShowSaveForm(false); setSaveName(""); }}>{t("cancelButton")}</Button>
          </div>
          </div>
        </FormField>
      ) : (
        <Button
          size="sm"
          icon="plus"
          disabled={!currentSql.trim()}
          onClick={() => setShowSaveForm(true)}
        >
          {t("saveCurrentQueryBtn")}
        </Button>
      )}

      {groups.length === 0 ? (
        <EmptyState
          size="inline"
          icon="folder"
          title={search ? t("noMatches") : t("noSnippetsEmpty").split("\n")[0]}
          description={search ? undefined : t("noSnippetsEmpty").split("\n")[1]}
        />
      ) : (
        <div role="listbox" className="flex flex-col">
          {groups.map((g) => (
            <div key={bucketKey(g.bucket)}>
              <SectionLabel count={g.items.length}>{bucketLabel(g.bucket)}</SectionLabel>
              {g.items.map((q) =>
                renamingId === q.id ? (
                  <RenameRow
                    key={q.id}
                    query={q}
                    onSave={async (name) => { await update(q.id, name, q.sql); setRenamingId(null); }}
                    onCancel={() => setRenamingId(null)}
                  />
                ) : (
                  (() => {
                    const rowMenu: MenuEntry[] = [
                      { label: t("sqlInsertAtCursor"), icon: "plus", onSelect: () => onInsert(q.sql) },
                      { label: t("sqlReplaceEditor"), icon: "terminal", onSelect: () => onReplace(q.sql) },
                      { label: t("sqlRunSnippet"), icon: "play", onSelect: () => onRun(q.sql) },
                      { label: t("sqlCopySql"), icon: "copy", onSelect: () => copy(q.sql) },
                      { label: t("tabRename"), icon: "pencil", onSelect: () => setRenamingId(q.id) },
                      { separator: true },
                      { label: t("confirmDeleteBtn"), icon: "trash", danger: true, onSelect: () => setDeletingId(q.id) },
                    ];
                    return (
                      <ListRow
                        key={q.id}
                        label={q.name}
                        description={<span className="ed-t-mono-caption truncate">{firstLine(q.sql)}</span>}
                        onClick={() => onReplace(q.sql)}
                        confirm={deletingId === q.id ? {
                          message: t("sqlDeleteSnippetBody"),
                          confirmLabel: t("confirmDeleteBtn"),
                          onConfirm: async () => { await remove(q.id); setDeletingId(null); },
                          onCancel: () => setDeletingId(null),
                        } : undefined}
                        actions={<MenuButton icon="more-h" label={t("dsActions")} items={rowMenu} />}
                        contextMenu={rowMenu}
                      />
                    );
                  })()
                ),
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
