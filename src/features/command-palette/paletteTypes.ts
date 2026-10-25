import type { ElementType } from "react";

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
  /** Extra fuzzy-matched text (e.g. `schema.table`, connection name). */
  keywords?: string;
  /** Substring-matched only. */
  description?: string;
  /** false for long free text (SQL) where subsequence matching is noise. Default true. */
  fuzzy?: boolean;
}

export interface PaletteItem extends Searchable {
  id: string;
  icon: ElementType;
  iconColor?: string;
  /** Throw to report failure; the palette shows it as an error toast. */
  action: () => void | Promise<void>;
}
