export type DayBucket = "today" | "yesterday" | { date: string } | "unknown";

const MS_PER_DAY = 86_400_000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function dayBucket(iso: string, now: Date = new Date()): DayBucket {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  const diff = Math.round((startOfDay(now) - startOfDay(d)) / MS_PER_DAY);
  if (diff <= 0) return "today";
  if (diff === 1) return "yesterday";
  return { date: d.toLocaleDateString() };
}

export function bucketKey(b: DayBucket): string {
  return typeof b === "string" ? b : b.date;
}

/** Groups items (newest first) by calendar day, preserving order within each group. */
export function groupByDay<T>(
  items: readonly T[],
  getIso: (item: T) => string,
  now: Date = new Date(),
): Array<{ bucket: DayBucket; items: T[] }> {
  const sorted = [...items].sort((a, b) => getIso(b).localeCompare(getIso(a)));
  const groups: Array<{ bucket: DayBucket; items: T[] }> = [];
  for (const item of sorted) {
    const bucket = dayBucket(getIso(item), now);
    const last = groups[groups.length - 1];
    if (last && bucketKey(last.bucket) === bucketKey(bucket)) last.items.push(item);
    else groups.push({ bucket, items: [item] });
  }
  return groups;
}
