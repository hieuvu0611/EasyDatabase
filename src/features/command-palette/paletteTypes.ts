import type { ElementType } from "react";
import type { SearchIndex } from "./searchText";

export type PaletteCategory = "commands" | "connections" | "tabs" | "tables" | "columns" | "snippets" | "history";
export type SearchCategory = "all" | PaletteCategory;

export const CATEGORY_ORDER: readonly PaletteCategory[] = ["commands", "connections", "tabs", "tables", "columns", "snippets", "history"];
export const SEARCH_CATEGORIES: readonly SearchCategory[] = ["all", ...CATEGORY_ORDER];

/** `/x term` jumps to a category. */
export const CATEGORY_PREFIX: Readonly<Record<string, PaletteCategory>> = {
  c: "commands", d: "connections", o: "tabs", t: "tables", f: "columns", s: "snippets", h: "history",
};

export interface Searchable {
  category: PaletteCategory;
  label: string;
  /** Extra text matched like the label (e.g. `schema.table`, column name). */
  keywords?: string;
  /** Matched by word/substring only, never by typo tolerance or initials. */
  description?: string;
  /** false for long free text (SQL) where typo tolerance and initials are noise. Default true. */
  fuzzy?: boolean;
  /** Pre-analyzed text for large lists (catalog); computed lazily when absent. */
  search?: SearchIndex;
}

export interface PaletteItem extends Searchable {
  id: string;
  icon: ElementType;
  iconColor?: string;
  /** Throw to report failure; the palette shows it as an error toast. */
  action: () => void | Promise<void>;
}
