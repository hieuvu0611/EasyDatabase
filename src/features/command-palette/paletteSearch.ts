import { compileSearch, narrows, scoreItem, type CompiledSearch } from "./searchScore";
import { CATEGORY_ORDER, CATEGORY_PREFIX, type PaletteCategory, type SearchCategory, type Searchable } from "./paletteTypes";

export const PER_GROUP_LIMIT = 8;
export const FLAT_LIMIT = 200;

export interface ParsedQuery { category: PaletteCategory | null; term: string }

export function parseQuery(raw: string): ParsedQuery {
  const match = /^\/([a-z])(?:\s+([\s\S]*))?$/.exec(raw);
  const category = match ? CATEGORY_PREFIX[match[1]] : undefined;
  if (match && category) return { category, term: (match[2] ?? "").trim() };
  return { category: null, term: raw.trim() };
}

export { scoreText } from "./searchScore";

export interface RankedGroup<T> { category: PaletteCategory; items: T[]; total: number; best: number }
export interface RankedResults<T> { groups: RankedGroup<T>[]; counts: Record<SearchCategory, number> }

interface Scored<T> { item: T; score: number; order: number }

export function rankResults<T extends Searchable>(items: readonly T[], query: ParsedQuery, selected: SearchCategory): RankedResults<T> {
  return rankCandidates(items, compileSearch(query.term), query.category ?? selected);
}

interface PreviousSearch<T> {
  search: CompiledSearch;
  category: SearchCategory;
  matches: readonly T[];
  results: RankedResults<T>;
}

/** Recent searches kept per item list, so backspace and re-typing reuse earlier work. */
const SEARCH_HISTORY_LIMIT = 16;

export function createPaletteRanker<T extends Searchable>() {
  const historyByItems = new WeakMap<readonly T[], PreviousSearch<T>[]>();

  return (items: readonly T[], query: ParsedQuery, selected: SearchCategory): RankedResults<T> => {
    const search = compileSearch(query.term);
    const category = query.category ?? selected;
    const history = historyByItems.get(items) ?? [];
    const hit = history.find((h) => h.search.key === search.key && h.search.mode === search.mode && h.category === category);
    if (hit) return hit.results;

    // Rescan the smallest earlier match set that provably contains every match of the new query.
    // Matches are kept in source order so category counts and score ties stay exact.
    const candidates = history.reduce<readonly T[]>(
      (best, h) => (narrows(h.search, search) && h.matches.length < best.length ? h.matches : best),
      items,
    );
    const matches: T[] | undefined = search.mode !== "empty" ? [] : undefined;
    const results = rankCandidates(candidates, search, category, matches);
    const entry = { search, category, matches: matches ?? items, results };
    historyByItems.set(items, [entry, ...history].slice(0, SEARCH_HISTORY_LIMIT));
    return results;
  };
}

function rankCandidates<T extends Searchable>(
  items: readonly T[],
  search: CompiledSearch,
  effective: SearchCategory,
  matchedItems?: T[],
): RankedResults<T> {
  const hasTerm = search.mode !== "empty";
  const compare = (a: Scored<T>, b: Scored<T>) =>
    hasTerm ? b.score - a.score || a.item.label.length - b.item.label.length || a.order - b.order : a.order - b.order;
  const limit = effective === "all" ? PER_GROUP_LIMIT : FLAT_LIMIT;
  const counts = Object.fromEntries(CATEGORY_ORDER.map((category) => [category, 0])) as Record<PaletteCategory, number>;
  const bestByCategory = new Map<PaletteCategory, Scored<T>[]>();
  let total = 0;

  items.forEach((item, order) => {
    if (item.category === "columns" && !hasTerm) return;
    const score = scoreItem(search, item);
    if (score === null) return;
    matchedItems?.push(item);
    counts[item.category]++;
    total++;
    if (effective !== "all" && effective !== item.category) return;

    const matches = bestByCategory.get(item.category) ?? [];
    const candidate = { item, score, order };
    let low = 0;
    let high = matches.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (compare(matches[middle], candidate) <= 0) low = middle + 1;
      else high = middle;
    }
    if (low < limit) {
      matches.splice(low, 0, candidate);
      if (matches.length > limit) matches.pop();
    }
    bestByCategory.set(item.category, matches);
  });

  const groups = CATEGORY_ORDER
    .filter((category) => effective === "all" || effective === category)
    .map((category) => {
      const matches = bestByCategory.get(category) ?? [];
      return { category, items: matches.map((s) => s.item), total: counts[category], best: matches[0]?.score ?? 0 };
    })
    .filter((g) => g.total > 0);
  const ordered = hasTerm ? [...groups].sort((a, b) => b.best - a.best) : groups;

  return { groups: ordered, counts: { ...counts, all: total } };
}
