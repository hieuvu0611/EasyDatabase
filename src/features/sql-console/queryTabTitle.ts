/** First "Query N" title not already used, so closing a tab never yields duplicate names. */
export function nextQueryTitle(tabs: { title: string }[]): string {
  const used = new Set(tabs.map((t) => t.title));
  let n = 1;
  while (used.has(`Query ${n}`)) n++;
  return `Query ${n}`;
}
