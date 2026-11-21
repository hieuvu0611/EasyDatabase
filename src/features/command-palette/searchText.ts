/** Text analysis for palette search: normalization, tokenization and typo distance. */

export interface AnalyzedText {
  /** Lowercased, accent-folded full text (`đơn_Hàng` → `don_hang`). */
  text: string;
  /** Words split on separators and camelCase (`orderItems` → `order`, `items`). */
  tokens: readonly string[];
  /** First letter of every token (`order_items` → `oi`). */
  initials: string;
}

const NON_ASCII = /[^\x00-\x7f]/;
const COMBINING_MARKS = /\p{M}+/gu;
const CAMEL_BOUNDARY = /(\p{Ll}|\p{N})(\p{Lu})/gu;
const TOKEN_SEPARATOR = /[^\p{L}\p{N}]+/u;
const EMPTY: AnalyzedText = { text: "", tokens: [], initials: "" };

/** Lowercase + strip diacritics. `đ` has no NFD decomposition, so it is mapped explicitly. */
export function normalizeText(text: string): string {
  const lower = text.toLowerCase();
  if (!NON_ASCII.test(lower)) return lower;
  return lower.normalize("NFD").replace(COMBINING_MARKS, "").replace(/đ/g, "d");
}

const isAsciiLower = (c: number) => c >= 97 && c <= 122;
const isAsciiUpper = (c: number) => c >= 65 && c <= 90;
const isAsciiDigit = (c: number) => c >= 48 && c <= 57;

/** Fast path for ASCII identifiers (the vast majority of catalog names). */
function asciiTokens(text: string): string[] {
  const tokens: string[] = [];
  let start = -1;
  let prev = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = i < text.length ? text.charCodeAt(i) : 0;
    const isWord = isAsciiLower(c) || isAsciiUpper(c) || isAsciiDigit(c);
    const camelBreak = isAsciiUpper(c) && (isAsciiLower(prev) || isAsciiDigit(prev));
    if (start >= 0 && (!isWord || camelBreak)) {
      tokens.push(text.slice(start, i).toLowerCase());
      start = -1;
    }
    if (isWord && start < 0) start = i;
    prev = c;
  }
  return tokens;
}

function unicodeTokens(text: string): string[] {
  return normalizeText(text.replace(CAMEL_BOUNDARY, "$1 $2")).split(TOKEN_SEPARATOR).filter(Boolean);
}

export function analyzeText(raw: string | undefined): AnalyzedText {
  if (!raw) return EMPTY;
  const tokens = NON_ASCII.test(raw) ? unicodeTokens(raw) : asciiTokens(raw);
  let initials = "";
  for (const token of tokens) initials += token[0];
  return { text: normalizeText(raw), tokens, initials };
}

/**
 * Smallest optimal-string-alignment (Damerau) distance between `query` and any prefix of `word`,
 * so `usre` matches `users` with one transposition while the user is still typing.
 */
export function prefixEditDistance(query: string, word: string, maxEdits: number): number {
  const n = query.length;
  const m = Math.min(word.length, n + maxEdits);
  let before: number[] = [];
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) {
      const cost = query[i - 1] === word[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && query[i - 1] === word[j - 2] && query[i - 2] === word[j - 1]) d = Math.min(d, before[j - 2] + 1);
      cur.push(d);
    }
    before = prev;
    prev = cur;
  }
  return Math.min(...prev);
}

/** Pre-analyzed fields of one palette item; built once when the item is created. */
export interface SearchIndex {
  label: AnalyzedText;
  keywords: AnalyzedText;
  description: AnalyzedText;
}

/** `cache` deduplicates repeated strings (column names, connection paths) within one catalog build. */
export function buildSearchIndex(
  label: string,
  keywords?: string,
  description?: string,
  cache?: Map<string, AnalyzedText>,
): SearchIndex {
  const analyze = (raw: string | undefined): AnalyzedText => {
    if (!raw || !cache) return analyzeText(raw);
    const hit = cache.get(raw);
    if (hit) return hit;
    const analyzed = analyzeText(raw);
    cache.set(raw, analyzed);
    return analyzed;
  };
  return { label: analyzeText(label), keywords: analyze(keywords), description: analyze(description) };
}
