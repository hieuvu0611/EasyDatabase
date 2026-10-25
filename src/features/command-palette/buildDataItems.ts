import { Table2, Eye, Layers, Columns3, Bookmark, History, AppWindow } from "lucide-react";
import type { TranslationKey } from "../../lib/i18n/mapping";
import type { CatalogEntry, CatalogKind, ConnectionConfig, ConnectionMeta } from "../../shared/types";
import type { OpenObject } from "../../stores/workspaceStore";
import type { HistoryEntry } from "../../stores/viewStore";
import type { SavedQuery } from "../../stores/savedQueriesStore";
import { tableObject } from "../workspace/workspaceObjects";
import { requireContextConnection } from "./contextConnection";
import { focusObject, openConsoleWithSql } from "./paletteActions";
import type { PaletteItem } from "./paletteTypes";

type T = (key: TranslationKey) => string;
const KIND_ICON: Record<CatalogKind, PaletteItem["icon"]> = { table: Table2, view: Eye, collection: Layers };
const KIND_COLOR: Record<CatalogKind, string> = { table: "var(--icon-blue)", view: "var(--icon-teal)", collection: "var(--icon-purple)" };
const KIND_KEY: Record<CatalogKind, TranslationKey> = { table: "cmdKindTable", view: "cmdKindView", collection: "cmdKindCollection" };
const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();
const consoleLabel = (t: T, conn: ConnectionMeta) => `${t("cmdConsoleLabel")}: ${conn.name}`;

export interface CatalogSource { conn: ConnectionMeta; entries: CatalogEntry[] }

export function buildTabItems(openObjects: OpenObject[], activeConnections: ConnectionMeta[]): PaletteItem[] {
  return openObjects.map((o): PaletteItem => ({
    id: `tab:${o.id}`, category: "tabs", label: o.label, icon: AppWindow, iconColor: "var(--icon-blue)",
    description: [activeConnections.find((c) => c.id === o.connId)?.name, o.database].filter(Boolean).join(" › "),
    action: () => focusObject(o),
  }));
}

export function buildTableItems(t: T, sources: CatalogSource[]): PaletteItem[] {
  return sources.flatMap(({ conn, entries }) => entries.map((e) => {
    const path = [conn.name, e.namespace].filter(Boolean).join(" › ");
    return {
      id: `table:${conn.id}:${e.namespace ?? ""}:${e.name}`, category: "tables" as const, label: e.name, icon: KIND_ICON[e.kind], iconColor: KIND_COLOR[e.kind],
      description: `${t(KIND_KEY[e.kind])} · ${path}`, keywords: e.namespace ? `${e.namespace}.${e.name}` : undefined,
      action: () => focusObject(tableObject(conn, e.name, e.namespace ?? undefined)),
    };
  }));
}

export function buildColumnItems(sources: CatalogSource[]): PaletteItem[] {
  return sources.flatMap(({ conn, entries }) => entries.flatMap((e) => e.columns.map((col) => ({
    id: `column:${conn.id}:${e.namespace ?? ""}:${e.name}:${col}`, category: "columns" as const, label: `${e.name}.${col}`, icon: Columns3,
    description: [conn.name, e.namespace].filter(Boolean).join(" › "), keywords: col,
    action: () => focusObject(tableObject(conn, e.name, e.namespace ?? undefined)),
  }))));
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
