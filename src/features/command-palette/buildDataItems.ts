import { Table2, Eye, Layers, Columns3, Bookmark, History, AppWindow } from "lucide-react";
import type { TranslationKey, translations } from "../../lib/i18n/mapping";
import type { CatalogEntry, CatalogKind, ConnectionConfig, ConnectionMeta } from "../../shared/types";
import type { OpenObject } from "../../stores/workspaceStore";
import type { HistoryEntry } from "../../stores/viewStore";
import type { SavedQuery } from "../../stores/savedQueriesStore";
import { tableObject } from "../workspace/workspaceObjects";
import { requireContextConnection } from "./contextConnection";
import { focusObject, openConsoleWithSql } from "./paletteActions";
import type { PaletteItem } from "./paletteTypes";
import { buildSearchIndex, type AnalyzedText } from "./searchText";

type T = (key: TranslationKey) => string;
const KIND_ICON: Record<CatalogKind, PaletteItem["icon"]> = { table: Table2, view: Eye, collection: Layers };
const KIND_COLOR: Record<CatalogKind, string> = { table: "var(--icon-blue)", view: "var(--icon-teal)", collection: "var(--icon-purple)" };
const KIND_KEY: Record<CatalogKind, TranslationKey> = { table: "cmdKindTable", view: "cmdKindView", collection: "cmdKindCollection" };
const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();
const consoleLabel = (t: T, conn: ConnectionMeta) => `${t("cmdConsoleLabel")}: ${conn.name}`;

interface CatalogItems { tables: PaletteItem[]; columns: PaletteItem[] }
type Language = keyof typeof translations;
const catalogItemsByEntries = new WeakMap<readonly CatalogEntry[], {
  conn: ConnectionMeta;
  language: Language;
  items: CatalogItems;
}>();

export function buildTabItems(openObjects: OpenObject[], activeConnections: ConnectionMeta[]): PaletteItem[] {
  return openObjects.map((o): PaletteItem => ({
    id: `tab:${o.id}`, category: "tabs", label: o.label, icon: AppWindow, iconColor: "var(--icon-blue)",
    description: [activeConnections.find((c) => c.id === o.connId)?.name, o.database].filter(Boolean).join(" › "),
    action: () => focusObject(o),
  }));
}

export function getCatalogItems(t: T, language: Language, conn: ConnectionMeta, entries: readonly CatalogEntry[]): CatalogItems {
  const cached = catalogItemsByEntries.get(entries);
  if (cached?.conn === conn && cached.language === language) return cached.items;

  const tables: PaletteItem[] = [];
  const columns: PaletteItem[] = [];
  // Search text is analyzed here, once per catalog load, so typing never re-tokenizes 100k+ strings.
  const analyzed = new Map<string, AnalyzedText>();
  for (const { name, namespace, kind, columns: columnNames } of entries) {
    const key = `${conn.id}:${namespace ?? ""}:${name}`;
    const path = [conn.name, namespace].filter(Boolean).join(" › ");
    const action = () => focusObject(tableObject(conn, name, namespace ?? undefined));
    const description = `${t(KIND_KEY[kind])} · ${path}`;
    const keywords = namespace ? `${namespace}.${name}` : undefined;
    tables.push({
      id: `table:${key}`, category: "tables", label: name, icon: KIND_ICON[kind], iconColor: KIND_COLOR[kind],
      description, keywords, action, search: buildSearchIndex(name, keywords, description, analyzed),
    });
    for (const col of columnNames) {
      const label = `${name}.${col}`;
      columns.push({
        id: `column:${key}:${col}`, category: "columns", label, icon: Columns3,
        description: path, keywords: col, action, search: buildSearchIndex(label, col, path, analyzed),
      });
    }
  }

  const items = { tables, columns };
  catalogItemsByEntries.set(entries, { conn, language, items });
  return items;
}

export function buildSnippetItems(t: T, queries: SavedQuery[]): PaletteItem[] {
  return queries.map((q): PaletteItem => ({
    id: `snippet:${q.id}`, category: "snippets", label: q.name, description: oneLine(q.sql), icon: Bookmark,
    action: () => {
      const conn = requireContextConnection(t("cmdNoActiveConnection"));
      openConsoleWithSql(conn, consoleLabel(t, conn), q.sql, q.name);
    },
  }));
}

export function buildHistoryItems(t: T, history: HistoryEntry[], saved: ConnectionConfig[], active: ConnectionMeta[]): PaletteItem[] {
  return history.map((h, idx): PaletteItem => ({
    id: `history:${idx}`, category: "history", label: oneLine(h.sql), fuzzy: false, icon: History,
    description: saved.find((c) => c.id === h.connId)?.name ?? t("cmdHistoryAnyConnection"),
    action: () => {
      const conn = active.find((c) => c.id === h.connId) ?? requireContextConnection(t("cmdNoActiveConnection"));
      openConsoleWithSql(conn, consoleLabel(t, conn), h.sql);
    },
  }));
}
