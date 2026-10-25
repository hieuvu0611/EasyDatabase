import type { Range } from "@tanstack/react-virtual";

/**
 * Range extractor for the row virtualizer: the overscanned range, widened outward to
 * multiples of `block`. The rendered rows then change once per `block` rows scrolled instead
 * of at every row boundary; frames in between are cheap composited scrolls with no DOM work.
 */
export function blockAlignedIndexes(range: Range, block: number): number[] {
  if (range.count === 0) return [];
  const start = Math.max(0, Math.floor((range.startIndex - range.overscan) / block) * block);
  const end = Math.min(range.count - 1, Math.ceil((range.endIndex + range.overscan + 1) / block) * block - 1);
  const indexes: number[] = [];
  for (let i = start; i <= end; i++) indexes.push(i);
  return indexes;
}
