import { CATEGORY_ORDER, CATEGORY_PREFIX, type PaletteCategory, type SearchCategory, type Searchable } from "./paletteTypes";

export const PER_GROUP_LIMIT = 8;
export const FLAT_LIMIT = 200;
const KEYWORD_WEIGHT = 0.8;
const DESCRIPTION_WEIGHT = 0.5;
const SCORE_EXACT = 1000;
const SCORE_PREFIX = 900;
const SCORE_BOUNDARY = 700;
const SCORE_SUBSTRING = 500;
const SCORE_SUBSTRING_MIN = 400;
const SCORE_FUZZY_BASE = 100;
const SCORE_FUZZY_MAX_BONUS = 200;

export interface ParsedQuery { category: PaletteCategory | null; term: string }

export function parseQuery(raw: string): ParsedQuery {
  const match = /^\/([a-z])(?:\s+([\s\S]*))?$/.exec(raw);
  const category = match ? CATEGORY_PREFIX[match[1]] : undefined;
  if (match && category) return { category, term: (match[2] ?? "").trim() };
  return { category: null, term: raw.trim() };
}

const isBoundary = (ch: string) => !/[a-z0-9]/.test(ch);

function subsequenceScore(q: string, s: string): number | null {
  let qi = 0;
  let streak = 0;
  let bonus = 0;
  for (let i = 0; i < s.length && qi < q.length; i++) {
    if (s[i] === q[qi]) { qi++; streak++; bonus += streak; } else { streak = 0; }
  }
  return qi === q.length ? SCORE_FUZZY_BASE + Math.min(bonus, SCORE_FUZZY_MAX_BONUS) : null;
}

/** Relevance of `text` for `term`; null = no match. */
export function scoreText(term: string, text: string, allowFuzzy = true): number | null {
  const q = term.toLowerCase();
  const s = text.toLowerCase();
  if (!q || !s) return null;
  if (s === q) return SCORE_EXACT;
  if (s.startsWith(q)) return SCORE_PREFIX;
  const idx = s.indexOf(q);
  if (idx > 0) return isBoundary(s[idx - 1]) ? SCORE_BOUNDARY : Math.max(SCORE_SUBSTRING_MIN, SCORE_SUBSTRING - idx);
  return allowFuzzy ? subsequenceScore(q, s) : null;
}

const weighted = (score: number | null, weight: number) => (score === null ? null : score * weight);

export function scoreItem(term: string, item: Searchable): number | null {
  if (!term) return 0;
  const fuzzy = item.fuzzy !== false;
  const scores = [
    scoreText(term, item.label, fuzzy),
    weighted(scoreText(term, item.keywords ?? "", fuzzy), KEYWORD_WEIGHT),
    weighted(scoreText(term, item.description ?? "", false), DESCRIPTION_WEIGHT),
  ].filter((s): s is number => s !== null);
  return scores.length > 0 ? Math.max(...scores) : null;
}

export interface RankedGroup<T> { category: PaletteCategory; items: T[]; total: number; best: number }
export interface RankedResults<T> { groups: RankedGroup<T>[]; counts: Record<SearchCategory, number> }

interface Scored<T> { item: T; score: number; order: number }

export function rankResults<T extends Searchable>(items: readonly T[], query: ParsedQuery, selected: SearchCategory): RankedResults<T> {
  const effective: SearchCategory = query.category ?? selected;
  const hasTerm = query.term.length > 0;
  const compare = (a: Scored<T>, b: Scored<T>) =>
    hasTerm ? b.score - a.score || a.item.label.length - b.item.label.length || a.order - b.order : a.order - b.order;
  const limit = effective === "all" ? PER_GROUP_LIMIT : FLAT_LIMIT;
  const counts = Object.fromEntries(CATEGORY_ORDER.map((category) => [category, 0])) as Record<PaletteCategory, number>;
  const bestByCategory = new Map<PaletteCategory, Scored<T>[]>();
  let total = 0;

  items.forEach((item, order) => {
    if (item.category === "columns" && !hasTerm) return;
    const score = scoreItem(query.term, item);
    if (score === null) return;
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
