import type { Searchable } from "./paletteTypes";
import { analyzeText, buildSearchIndex, normalizeText, prefixEditDistance, type AnalyzedText, type SearchIndex } from "./searchText";

/** Per-word match tiers, best first (Elasticsearch-style: exact > prefix > ILIKE substring > typo > initials). */
const SCORE_EXACT = 1000;
const SCORE_PREFIX = 900;
const SCORE_WORD_EXACT = 800;
const SCORE_WORD_PREFIX = 700;
const SCORE_SUBSTRING = 500;
const SCORE_SUBSTRING_MIN = 400;
const SCORE_PATTERN = 350;
const SCORE_FUZZY = 300;
const SCORE_FUZZY_PER_EDIT = 50;
const SCORE_INITIALS = 250;
/** Field boosts, like `multi_match` with `label^1 keywords^0.8 description^0.5`. */
const KEYWORD_WEIGHT = 0.8;
const DESCRIPTION_WEIGHT = 0.5;
/** Multi-word bonuses: every word hit the label / words appear in typed order. */
const LABEL_COVERAGE_BONUS = 40;
const ORDER_BONUS = 20;
const WILDCARDS = /[%*]+/;

/**
 * What a query word is allowed to match, by length (decided with the product owner):
 * 1 char → prefix only · 2 → + substring/initials · 3–5 → + 1 typo · 6+ → + 2 typos.
 */
type MatchLevel = 0 | 1 | 2 | 3;
const levelFor = (length: number): MatchLevel => (length <= 1 ? 0 : length === 2 ? 1 : length <= 5 ? 2 : 3);
const MAX_EDITS: Record<MatchLevel, number> = { 0: 0, 1: 0, 2: 1, 3: 2 };

export interface CompiledSearch {
  /** Normalized query text; used to detect "the user only typed more". */
  key: string;
  mode: "empty" | "words" | "pattern";
  words: readonly string[];
  levels: readonly MatchLevel[];
  /** Literal parts between `%`/`*` wildcards (ILIKE `%a%b%`). */
  segments: readonly string[];
}

export function compileSearch(term: string): CompiledSearch {
  const key = normalizeText(term.trim());
  const empty: CompiledSearch = { key, mode: "empty", words: [], levels: [], segments: [] };
  if (!key) return empty;
  if (WILDCARDS.test(key)) {
    const segments = key.split(WILDCARDS).filter(Boolean);
    return segments.length > 0 ? { ...empty, mode: "pattern", segments } : { ...empty, key: "" };
  }
  const words = key.split(/\s+/).filter(Boolean);
  return { ...empty, mode: "words", words, levels: words.map((w) => levelFor(w.length)) };
}

/**
 * True when every item matching `next` also matched `prev`, so `prev`'s matches can be rescanned
 * instead of the whole list. Only holds while no word crosses a length threshold that unlocks a
 * looser tier (e.g. 2 → 3 chars enables typo tolerance).
 */
export function narrows(prev: CompiledSearch, next: CompiledSearch): boolean {
  return prev.mode !== "empty" && prev.mode === next.mode && next.key.startsWith(prev.key)
    && prev.levels.every((level, i) => next.levels[i] === level);
}

interface FieldRules { loose: boolean; fuzzy: boolean }
const STRICT: FieldRules = { loose: false, fuzzy: false };

function wordScore(word: string, level: MatchLevel, field: AnalyzedText, rules: FieldRules): number | null {
  const { text, tokens, initials } = field;
  if (!text) return null;
  const idx = text.indexOf(word);
  if (idx === 0) return text.length === word.length ? SCORE_EXACT : SCORE_PREFIX;
  if (idx > 0) {
    let best: number | null = null;
    for (const token of tokens) {
      if (token === word) return SCORE_WORD_EXACT;
      if (best === null && token.startsWith(word)) best = SCORE_WORD_PREFIX;
    }
    if (best !== null || level === 0) return best;
    return Math.max(SCORE_SUBSTRING_MIN, SCORE_SUBSTRING - idx);
  }
  if (level === 0) return null;
  if (rules.loose && initials.startsWith(word)) return SCORE_INITIALS;
  if (!rules.fuzzy || level < 2) return null;
  const maxEdits = MAX_EDITS[level];
  let edits = maxEdits + 1;
  for (const token of tokens) {
    if (token[0] === word[0]) edits = Math.min(edits, prefixEditDistance(word, token, maxEdits));
  }
  return edits <= maxEdits ? SCORE_FUZZY - edits * SCORE_FUZZY_PER_EDIT : null;
}

type RuleKey = "strict" | "loose" | "fuzzy";
const ruleKey = (rules: FieldRules): RuleKey => (rules.fuzzy ? "fuzzy" : rules.loose ? "loose" : "strict");
/**
 * Keyword/description texts are shared objects (one per column name / connection path), so their
 * score is computed once per query word instead of once per item.
 */
type SharedScores = Record<RuleKey, WeakMap<AnalyzedText, number | null>>;
const sharedScoresBySearch = new WeakMap<CompiledSearch, SharedScores[]>();

function sharedWordScore(search: CompiledSearch, i: number, field: AnalyzedText, rules: FieldRules): number | null {
  let perWord = sharedScoresBySearch.get(search);
  if (!perWord) {
    perWord = search.words.map(() => ({ strict: new WeakMap(), loose: new WeakMap(), fuzzy: new WeakMap() }));
    sharedScoresBySearch.set(search, perWord);
  }
  const memo = perWord[i][ruleKey(rules)];
  const cached = memo.get(field);
  if (cached !== undefined) return cached;
  const score = wordScore(search.words[i], search.levels[i], field, rules);
  memo.set(field, score);
  return score;
}

function patternMatches(segments: readonly string[], text: string): boolean {
  let from = 0;
  for (const segment of segments) {
    const at = text.indexOf(segment, from);
    if (at < 0) return false;
    from = at + segment.length;
  }
  return true;
}

const lazyIndexes = new WeakMap<Searchable, SearchIndex>();
function indexFor(item: Searchable): SearchIndex {
  if (item.search) return item.search;
  let index = lazyIndexes.get(item);
  if (!index) {
    index = buildSearchIndex(item.label, item.keywords, item.description);
    lazyIndexes.set(item, index);
  }
  return index;
}

function scorePattern(segments: readonly string[], index: SearchIndex): number | null {
  if (patternMatches(segments, index.label.text)) return SCORE_PATTERN;
  if (patternMatches(segments, index.keywords.text)) return SCORE_PATTERN * KEYWORD_WEIGHT;
  if (patternMatches(segments, index.description.text)) return SCORE_PATTERN * DESCRIPTION_WEIGHT;
  return null;
}

/** Every word must match some field (AND, cross-field); the score averages the best field per word. */
function scoreWords(search: CompiledSearch, index: SearchIndex, rules: FieldRules): number | null {
  let total = 0;
  let labelHits = 0;
  for (let i = 0; i < search.words.length; i++) {
    const word = search.words[i];
    const level = search.levels[i];
    const label = wordScore(word, level, index.label, rules);
    const best = Math.max(
      label ?? 0,
      (sharedWordScore(search, i, index.keywords, rules) ?? 0) * KEYWORD_WEIGHT,
      (sharedWordScore(search, i, index.description, STRICT) ?? 0) * DESCRIPTION_WEIGHT,
    );
    if (best === 0) return null;
    total += best;
    if (label !== null) labelHits++;
  }
  const count = search.words.length;
  const score = total / count;
  if (count === 1 || labelHits < count) return score;
  return score + LABEL_COVERAGE_BONUS + (inTypedOrder(search.words, index.label.text) ? ORDER_BONUS : 0);
}

function inTypedOrder(words: readonly string[], text: string): boolean {
  let from = 0;
  for (const word of words) {
    const at = text.indexOf(word, from);
    if (at < 0) return false;
    from = at + word.length;
  }
  return true;
}

/** Relevance of `item` for `search`; 0 for an empty query, null when it does not match. */
export function scoreItem(search: CompiledSearch, item: Searchable): number | null {
  if (search.mode === "empty") return 0;
  const index = indexFor(item);
  if (search.mode === "pattern") return scorePattern(search.segments, index);
  const loose = item.fuzzy !== false;
  // Typo tolerance skips columns: they are ~95% of items and the costliest tier.
  return scoreWords(search, index, { loose, fuzzy: loose && item.category !== "columns" });
}

/** Relevance of a single text for `term`; null = no match. */
export function scoreText(term: string, text: string, allowFuzzy = true): number | null {
  const search = compileSearch(term);
  if (search.mode === "empty" || !text) return null;
  const index: SearchIndex = { label: analyzeText(text), keywords: analyzeText(""), description: analyzeText("") };
  if (search.mode === "pattern") return scorePattern(search.segments, index);
  return scoreWords(search, index, { loose: allowFuzzy, fuzzy: allowFuzzy });
}
